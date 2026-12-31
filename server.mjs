import express from "express";
import multer from "multer";
import QRCode from "qrcode";
import {
  randomBytes,
  createHash,
  createHmac,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openStore } from "./store.mjs";

const dir = dirname(fileURLToPath(import.meta.url));
const giftTemplate = readFileSync(resolve(dir, "templates/gift.html"), "utf8");
const id = () => randomBytes(16).toString("hex");
const secret = () => randomBytes(32).toString("base64url");
const hash = (v) => createHash("sha256").update(v).digest("hex");
const eq = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const aa = Buffer.from(a),
    bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
};
const validId = (v) => typeof v === "string" && /^[a-f0-9]{32}$/.test(v);
const validToken = (v) =>
  typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
const now = () => Date.now();
const HOUR = 3600000;
const fields = (...pairs) => Object.fromEntries(pairs);
const CLEAN_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
  "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
};
const jsonScript = (o) =>
  JSON.stringify(o)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
const text = (v, max = 200, required = false) => {
  const s = typeof v === "string" ? v.trim() : "";
  if (required && !s)
    throw Object.assign(Error("Please complete all required fields."), {
      status: 400,
    });
  if (s.length > max)
    throw Object.assign(Error("A field is too long."), { status: 400 });
  return s;
};
const bad = (msg, status = 400) => Object.assign(Error(msg), { status });
const validStatus = new Set([
  "READY",
  "PREVIEW_ACTIVE",
  "PAYMENT_PENDING",
  "UNLOCKED",
]);
const mediaInfo = (f) => {
  const b = f.buffer;
  if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255)
    return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "image/png";
  if (
    b.subarray(0, 4).toString() === "RIFF" &&
    b.subarray(8, 12).toString() === "WEBP"
  )
    return "image/webp";
  if (
    b.subarray(0, 3).toString() === "ID3" ||
    (b.length >= 2 && b[0] === 255 && (b[1] & 0xe0) === 0xe0)
  )
    return "audio/mpeg";
  if (
    b.subarray(0, 4).toString() === "RIFF" &&
    b.subarray(8, 12).toString() === "WAVE"
  )
    return "audio/wav";
  if (b.subarray(0, 4).toString() === "OggS") return "audio/ogg";
  if (b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])))
    return "audio/webm";
  if (b.subarray(4, 8).toString() === "ftyp") return "audio/mp4";
  return null;
};
function limit(windowMs, max, keyFn = (req) => req.ip) {
  const m = new Map();
  let swept = 0;
  return (req, res, next) => {
    const t = now();
    if (t - swept > windowMs) {
      swept = t;
      for (const [k, v] of m) if (v.until < t) m.delete(k);
    }
    const k = keyFn(req);
    let v = m.get(k);
    if (!v || v.until < t) {
      v = { count: 0, until: t + windowMs };
      m.set(k, v);
    }
    if (++v.count > max)
      return res
        .status(429)
        .json({ error: "Too many requests. Try again later." });
    next();
  };
}
export async function createApp(env = process.env) {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12)
    throw Error(
      "ADMIN_PASSWORD must be at least 12 characters. Set it in .env.",
    );
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32)
    throw Error("SESSION_SECRET must be at least 32 characters.");
  const production = env.NODE_ENV === "production";
  const configured = env.PUBLIC_BASE_URL ? new URL(env.PUBLIC_BASE_URL) : null;
  if (
    configured &&
    (!["http:", "https:"].includes(configured.protocol) ||
      configured.pathname !== "/" ||
      configured.search ||
      configured.hash ||
      configured.username ||
      configured.password)
  )
    throw Error(
      "PUBLIC_BASE_URL must be an origin, e.g. https://gifts.example.com",
    );
  if (production && (!configured || configured.protocol !== "https:"))
    throw Error("Production requires an HTTPS PUBLIC_BASE_URL.");
  const price = Number(env.GIFT_PRICE_INR || 149);
  if (!Number.isSafeInteger(price) || price < 1 || price > 100000)
    throw Error("GIFT_PRICE_INR must be a positive integer.");
  const upi = text(env.UPI_ID, 100),
    merchant = text(env.UPI_NAME || "LittleWorld Gifts", 80),
    support = text(env.SUPPORT_WHATSAPP, 20);
  if (upi && !/^[\w.\-]+@[\w.\-]+$/.test(upi)) throw Error("Invalid UPI_ID");
  if (support && !/^\d{8,15}$/.test(support))
    throw Error("SUPPORT_WHATSAPP should contain country code and digits only");
  const store = await openStore(env);
  const app = express();
  app.disable("x-powered-by");
  if (env.TRUST_PROXY === "1") app.set("trust proxy", 1);
  const origin = (req) =>
    configured?.origin || req.protocol + "://" + req.get("host");
  const publicUrl = (req, g) => origin(req) + "/g/" + g.id;
  const noStore = (req, res, next) => {
    res.set(CLEAN_HEADERS);
    next();
  };
  app.use(noStore);
  app.use("/api", express.json({ limit: "80kb" }));
  app.use("/api", (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD") return next();
    const o = req.get("origin");
    if (o && o !== origin(req))
      return res
        .status(403)
        .json({ error: "Cross-origin request not allowed." });
    next();
  });
  app.use(
    "/static",
    express.static(resolve(dir, "public"), {
      index: false,
      fallthrough: false,
      immutable: false,
      maxAge: 0,
    }),
  );
  const sendPage = (res, name) => {
    res.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
    );
    res.sendFile(resolve(dir, "public", name));
  };
  app.get("/", (req, res) => sendPage(res, "index.html"));
  app.get("/order/:id", (req, res) =>
    validId(req.params.id)
      ? sendPage(res, "order.html")
      : res.status(404).send("Invalid order."),
  );
  app.get("/admin", (req, res) => sendPage(res, "admin.html"));
  app.get("/healthz", (req, res) => res.json({ ok: true }));
  app.get("/api/settings", (req, res) =>
    res.json({
      price,
      merchant,
      paymentConfigured: !!upi,
      support,
      previewHours: 24,
    }),
  );
  async function orderBy(idValue) {
    if (!validId(idValue)) return null;
    return store.get("SELECT * FROM gifts WHERE id=?", [idValue]);
  }
  async function state(g) {
    if (g?.status === "PREVIEW_ACTIVE" && Number(g.preview_expires) <= now()) {
      await store.run(
        "UPDATE gifts SET status='PAYMENT_PENDING',preview_hash=NULL,updated_at=? WHERE id=? AND status='PREVIEW_ACTIVE' AND preview_expires<=?",
        [now(), g.id, now()],
      );
      return orderBy(g.id);
    }
    return g;
  }
  async function managed(req) {
    const token = (req.get("authorization") || "").replace(/^Bearer /, "");
    if (!validToken(token)) throw bad("Private management key required.", 401);
    const g = await orderBy(req.params.id);
    if (!g || !eq(g.manage_hash, hash(token)))
      throw bad("Order or management key not found.", 404);
    return state(g);
  }
  const summary = (req, g) => {
    const p = JSON.parse(g.payload);
    return {
      id: g.id,
      status: g.status,
      recipient: p.recipient,
      sender: p.sender,
      recipientPhone: p.recipientPhone || "",
      price: g.price,
      publicUrl: publicUrl(req, g),
      previewExpires: g.preview_expires,
      previewDoneAt: g.preview_done_at,
      createdAt: g.created_at,
      unlockedAt: g.unlocked_at,
      paymentRef: g.payment_ref,
      paymentSubmittedAt: g.payment_submitted_at,
      upi,
      merchant,
      support,
      paymentConfigured: !!upi,
    };
  };
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 8 * 1024 * 1024,
      files: 17,
      fields: 1,
      fieldSize: 64 * 1024,
      parts: 18,
    },
  }).fields([
    { name: "photos", maxCount: 12 },
    { name: "voices", maxCount: 4 },
    { name: "song", maxCount: 1 },
  ]);
  app.post(
    "/api/orders",
    limit(15 * 60 * 1000, 30),
    (req, res, next) => {
      const n = Number(req.get("content-length"));
      if (!Number.isSafeInteger(n) || n <= 0)
        return res
          .status(411)
          .json({ error: "A request size is required for media uploads." });
      if (n > 34 * 1024 * 1024)
        return res
          .status(413)
          .json({ error: "Combined media is too large (maximum 32 MB)." });
      next();
    },
    upload,
    async (req, res) => {
      let form;
      try {
        form = JSON.parse(req.body.payload || "{}");
      } catch {
        throw bad("Invalid form.");
      }
      const recipient = text(form.recipient, 100, true),
        sender = text(form.sender, 100, true),
        buyerContact = text(form.buyerContact, 40, true);
      if (!/^\+?[\d\s()\-]{8,22}$/.test(buyerContact))
        throw bad("Enter a valid WhatsApp contact number.");
      const recipientPhone = text(form.recipientPhone, 20).replace(
        /[^\d]/g,
        "",
      );
      if (recipientPhone && !/^\d{8,15}$/.test(recipientPhone))
        throw bad("Enter recipient WhatsApp number with country code.");
      const year = Number(form.year);
      if (!Number.isInteger(year) || year < 2024 || year > 2200)
        throw bad("Enter a valid celebration year.");
      const wishes = Array.isArray(form.wishes) ? form.wishes : [];
      if (wishes.length !== 3) throw bad("Enter three firefly wishes.");
      const base = {
        recipient,
        sender,
        recipientPhone,
        year,
        opening: text(form.opening, 500, true),
        letter: text(form.letter, 2000, true),
        closing: text(form.closing, 500, true),
        wishes: wishes.map((w, i) => [
          ["For your smile", "For your dreams", "For us"][i],
          text(w, 500, true),
        ]),
        voiceText: text(form.voiceText, 1000),
        photos: [],
        voices: [],
        voice: "",
        song: null,
        showEditor: false,
      };
      const gId = id(),
        manage = secret(),
        created = now(),
        files = req.files || {},
        assets = [];
      const total = Object.values(files)
        .flat()
        .reduce((sum, f) => sum + f.size, 0);
      if (total > 32 * 1024 * 1024)
        throw bad("Combined uploads must be 32 MB or less.", 413);
      function add(f, kind, caption) {
        const mime = mediaInfo(f);
        if (!mime || !mime.startsWith(kind === "photo" ? "image/" : "audio/"))
          throw bad("Unsupported or invalid " + kind + " file.");
        if (kind === "photo" && f.size > 3 * 1024 * 1024)
          throw bad("Each photo must be 3 MB or less.");
        const mediaId = id();
        assets.push({ id: mediaId, mime, bytes: f.buffer });
        return { id: mediaId, caption: text(caption, 120) || "" };
      }
      (files.photos || []).forEach((f, i) =>
        base.photos.push(
          add(f, "photo", form.photoCaptions?.[i] || "Memory " + (i + 1)),
        ),
      );
      (files.voices || []).forEach((f, i) =>
        base.voices.push(
          add(f, "voice", form.voiceCaptions?.[i] || "Voice note " + (i + 1)),
        ),
      );
      if (files.song?.[0])
        base.song = add(files.song[0], "song", "Background song");
      if (base.song && !form.musicPermission)
        throw bad("Confirm you have permission to upload the background song.");
      await store.transaction(async (tx) => {
        await tx.run(
          "INSERT INTO gifts(id,manage_hash,status,price,payload,buyer_contact,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
          [
            gId,
            hash(manage),
            "READY",
            price,
            JSON.stringify(base),
            buyerContact,
            created,
            created,
          ],
        );
        for (const a of assets)
          await tx.run(
            "INSERT INTO media(id,gift_id,mime,bytes) VALUES(?,?,?,?)",
            [a.id, gId, a.mime, a.bytes],
          );
      });
      const g = await orderBy(gId);
      res
        .status(201)
        .json({
          ...summary(req, g),
          manageUrl: origin(req) + "/order/" + gId + "#" + manage,
          manageToken: manage,
        });
    },
  );
  app.get("/api/orders/:id", async (req, res) =>
    res.json(summary(req, await managed(req))),
  );
  app.post("/api/orders/:id/preview", async (req, res) => {
    const g = await managed(req);
    if (g.status === "UNLOCKED")
      throw bad("This gift is already unlocked.", 409);
    if (g.status === "PAYMENT_PENDING")
      throw bad(
        "Your one-time preview has ended. Complete payment to unlock.",
        409,
      );
    // Reissue a private session token while the one preview is active. Older preview URLs stop working.
    const key = secret(),
      expires =
        g.status === "PREVIEW_ACTIVE"
          ? Number(g.preview_expires)
          : now() + 24 * HOUR;
    const changed = await store.run(
      "UPDATE gifts SET status='PREVIEW_ACTIVE',preview_hash=?,preview_expires=?,updated_at=? WHERE id=? AND status IN ('READY','PREVIEW_ACTIVE') AND (preview_expires IS NULL OR preview_expires>?)",
      [hash(key), expires, now(), g.id, now()],
    );
    if (!changed) throw bad("Preview is no longer available.", 409);
    res.json({
      previewUrl: origin(req) + "/preview/" + g.id + "/" + key,
      expires,
    });
  });
  app.post("/api/orders/:id/payment", async (req, res) => {
    const g = await managed(req);
    if (g.status !== "PAYMENT_PENDING")
      throw bad(
        "Complete your preview first. This gift may already be unlocked.",
        409,
      );
    const ref = text(req.body.reference, 120, true);
    if (ref.length < 4)
      throw bad(
        "Enter the UPI transaction reference or payment confirmation reference.",
      );
    const changed = await store.run(
      "UPDATE gifts SET payment_ref=?,payment_submitted_at=?,updated_at=? WHERE id=? AND status='PAYMENT_PENDING'",
      [ref, now(), now(), g.id],
    );
    if (!changed) throw bad("Gift status changed. Refresh your order.", 409);
    res.json(summary(req, await orderBy(g.id)));
  });
  async function previewAccess(gId, key) {
    if (!validToken(key)) return null;
    const g = await state(await orderBy(gId));
    return g && g.status === "PREVIEW_ACTIVE" && eq(g.preview_hash, hash(key))
      ? g
      : null;
  }
  app.post("/api/preview/:id/:key/complete", async (req, res) => {
    const g = await previewAccess(req.params.id, req.params.key);
    if (!g) throw bad("Preview is locked or expired.", 403);
    const changed = await store.run(
      "UPDATE gifts SET status='PAYMENT_PENDING',preview_done_at=?,preview_hash=NULL,updated_at=? WHERE id=? AND status='PREVIEW_ACTIVE' AND preview_hash=? AND preview_expires>?",
      [now(), now(), g.id, hash(req.params.key), now()],
    );
    if (!changed) throw bad("Preview is no longer available.", 409);
    res.json({
      ok: true,
      status: "PAYMENT_PENDING",
      orderPath: "/order/" + g.id,
    });
  });
  function renderGift(req, res, g, mode, key) {
    const p = JSON.parse(g.payload),
      prefix =
        mode === "preview"
          ? "/content/p/" + g.id + "/" + key + "/"
          : "/content/g/" + g.id + "/";
    const { recipientPhone, ...visible } = p;
    const cfg = {
      ...visible,
      photos: p.photos.map((a) => ({ src: prefix + a.id, caption: a.caption })),
      voices: p.voices.map((a) => ({ src: prefix + a.id, caption: a.caption })),
      song: p.song ? prefix + p.song.id : "",
      hosted: {
        mode,
        complete:
          mode === "preview"
            ? "/api/preview/" + g.id + "/" + key + "/complete"
            : null,
        orderPath: "/order/" + g.id,
      },
      showEditor: false,
    };
    const body = giftTemplate.replace(
      /(<script type="application\/json" id="gift-config">)[\s\S]*?(<\/script>)/,
      (_, a, b) => a + jsonScript(cfg) + b,
    );
    res.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
    );
    res.type("html").send(body);
  }
  app.get("/g/:id", async (req, res) => {
    const g = await orderBy(req.params.id);
    if (!g) return res.status(404).send("Gift not found.");
    if (g.status !== "UNLOCKED") return sendPage(res, "locked.html");
    return renderGift(req, res, g, "gift");
  });
  app.get("/preview/:id/:key", async (req, res) => {
    const g = await previewAccess(req.params.id, req.params.key);
    if (!g)
      return res
        .status(403)
        .sendFile(resolve(dir, "public", "preview-locked.html"));
    return renderGift(req, res, g, "preview", req.params.key);
  });
  async function sendMedia(req, res, g) {
    if (!g || !validId(req.params.media)) return res.status(404).end();
    const row = await store.get(
      "SELECT mime,bytes FROM media WHERE id=? AND gift_id=?",
      [req.params.media, g.id],
    );
    if (!row) return res.status(404).end();
    const bytes = Buffer.from(row.bytes);
    res.set({
      "Content-Type": row.mime,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
    });
    const range = req.get("range");
    if (range) {
      const r = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!r || (!r[1] && !r[2]))
        return res
          .status(416)
          .set("Content-Range", "bytes */" + bytes.length)
          .end();
      let start = r[1]
          ? Number(r[1])
          : Math.max(0, bytes.length - Number(r[2])),
        end =
          r[1] && r[2]
            ? Math.min(Number(r[2]), bytes.length - 1)
            : bytes.length - 1;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        start > end ||
        start >= bytes.length
      )
        return res
          .status(416)
          .set("Content-Range", "bytes */" + bytes.length)
          .end();
      return res
        .status(206)
        .set({
          "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
          "Content-Length": end - start + 1,
        })
        .end(bytes.subarray(start, end + 1));
    }
    res.set("Content-Length", bytes.length);
    return res.end(bytes);
  }
  app.get("/content/g/:id/:media", async (req, res) => {
    const g = await orderBy(req.params.id);
    return sendMedia(req, res, g?.status === "UNLOCKED" ? g : null);
  });
  app.get("/content/p/:id/:key/:media", async (req, res) =>
    sendMedia(req, res, await previewAccess(req.params.id, req.params.key)),
  );
  app.get("/api/orders/:id/qr", async (req, res) => {
    const g = await managed(req);
    if (g.status !== "UNLOCKED")
      throw bad("Unlock this gift before downloading its QR.", 403);
    const qr = await QRCode.toBuffer(publicUrl(req, g), {
      width: 720,
      margin: 3,
      errorCorrectionLevel: "M",
      color: { dark: "#21172a", light: "#ffffff" },
    });
    res
      .type("png")
      .set(
        "Content-Disposition",
        'attachment; filename="littleworld-' + g.id + '.png"',
      )
      .send(qr);
  });
  // Admin authentication uses signed, short-lived HttpOnly cookies. Credentials never reach the buyer.
  const sign = (v) =>
    createHmac("sha256", env.SESSION_SECRET).update(v).digest("base64url");
  const cookieName = "lw_admin";
  function adminCookie(req) {
    const c = (req.headers.cookie || "")
      .split(";")
      .map((v) => v.trim())
      .find((x) => x.startsWith(cookieName + "="));
    return c?.slice(cookieName.length + 1) || "";
  }
  function isAdmin(req) {
    const t = adminCookie(req),
      [expiry, nonce, sig] = t.split(".");
    return (
      /^\d+$/.test(expiry || "") &&
      Number(expiry) > now() &&
      !!nonce &&
      eq(sig, sign(expiry + "." + nonce))
    );
  }
  function requireAdmin(req, res, next) {
    if (!isAdmin(req))
      return res.status(401).json({ error: "Administrator sign-in required." });
    if (req.method !== "GET" && req.get("x-admin-action") !== "1")
      return res.status(403).json({ error: "Invalid admin action." });
    next();
  }
  app.post("/api/admin/login", limit(15 * 60 * 1000, 10), (req, res) => {
    const p = typeof req.body?.password === "string" ? req.body.password : "";
    if (p.length > 500 || !eq(hash(p), hash(env.ADMIN_PASSWORD)))
      return res.status(401).json({ error: "Incorrect password." });
    const value = now() + 8 * HOUR + "." + secret();
    res.cookie(cookieName, value + "." + sign(value), {
      httpOnly: true,
      secure: configured?.protocol === "https:",
      sameSite: "strict",
      path: "/api/admin",
      maxAge: 8 * HOUR,
    });
    res.json({ ok: true });
  });
  app.get("/api/admin/session", (req, res) =>
    res.json({ authenticated: isAdmin(req) }),
  );
  app.post("/api/admin/logout", requireAdmin, (req, res) => {
    res.clearCookie(cookieName, {
      httpOnly: true,
      secure: configured?.protocol === "https:",
      sameSite: "strict",
      path: "/api/admin",
    });
    res.json({ ok: true });
  });
  app.get("/api/admin/orders", requireAdmin, async (req, res) => {
    await store.run(
      "UPDATE gifts SET status='PAYMENT_PENDING',preview_hash=NULL,updated_at=? WHERE status='PREVIEW_ACTIVE' AND preview_expires<=?",
      [now(), now()],
    );
    const requested = String(req.query.status || "ALL");
    const filter = validStatus.has(requested) ? requested : null;
    const q = text(req.query.q, 100).toLowerCase();
    const clauses = [],
      args = [];
    if (filter) {
      clauses.push("status=?");
      args.push(filter);
    }
    if (q) {
      clauses.push(
        "(LOWER(id) LIKE ? OR LOWER(payload) LIKE ? OR LOWER(buyer_contact) LIKE ? OR LOWER(COALESCE(payment_ref,'')) LIKE ?)",
      );
      args.push(...Array(4).fill("%" + q + "%"));
    }
    const raw = await store.all(
      "SELECT id,status,price,payload,buyer_contact,payment_ref,payment_submitted_at,created_at,unlocked_at FROM gifts" +
        (clauses.length ? " WHERE " + clauses.join(" AND ") : "") +
        " ORDER BY created_at DESC LIMIT 500",
      args,
    );
    const cards = await store.all(
      "SELECT status,COUNT(*) AS n FROM gifts GROUP BY status",
    );
    const orders = raw.map((r) => {
      const p = JSON.parse(r.payload);
      return {
        ...r,
        payload: undefined,
        recipient: p.recipient,
        sender: p.sender,
        publicUrl: publicUrl(req, r),
      };
    });
    res.json({
      orders,
      counts: Object.fromEntries(cards.map((r) => [r.status, Number(r.n)])),
    });
  });
  app.post("/api/admin/orders/:id/unlock", requireAdmin, async (req, res) => {
    const g = await state(await orderBy(req.params.id));
    if (!g) throw bad("Gift not found.", 404);
    if (g.status === "UNLOCKED")
      return res.json({
        ok: true,
        status: "UNLOCKED",
        publicUrl: publicUrl(req, g),
      });
    if (g.status !== "PAYMENT_PENDING")
      throw bad("Customer must complete (or expire) their preview first.", 409);
    if (req.body.confirmPayment !== true)
      throw bad("Confirm that you have verified receipt of payment.");
    const reference = text(req.body.reference || g.payment_ref, 120, true);
    const changed = await store.run(
      "UPDATE gifts SET status='UNLOCKED',payment_ref=?,unlocked_at=?,updated_at=?,preview_hash=NULL WHERE id=? AND status='PAYMENT_PENDING'",
      [reference, now(), now(), g.id],
    );
    if (!changed) throw bad("Gift status changed. Refresh the dashboard.", 409);
    res.json({ ok: true, status: "UNLOCKED", publicUrl: publicUrl(req, g) });
  });
  app.use((req, res) => res.status(404).json({ error: "Not found." }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof multer.MulterError)
      return res
        .status(400)
        .json({
          error:
            err.code === "LIMIT_FILE_SIZE"
              ? "Each audio file must be at most 8 MB."
              : "Upload limits exceeded.",
        });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res
      .status(status)
      .json({
        error:
          status >= 500
            ? "Something went wrong on the server. Please try again."
            : err.message,
      });
  });
  return { app, store };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { app, store } = await createApp();
  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, () =>
    console.log("LittleWorld Gifts running on port " + port),
  );
  const shutdown = () =>
    server.close(async () => {
      await store.close();
      process.exit(0);
    });
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
