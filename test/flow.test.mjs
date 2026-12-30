import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import QRCode from 'qrcode';
import { createApp } from '../server.mjs';

test('one-time preview, access control, manual payment, QR and durable unlock', async t=>{
 const root=await mkdtemp(resolve(tmpdir(),'littleworld-'));
 const env={ADMIN_PASSWORD:'test-password-very-strong',SESSION_SECRET:'test-secret-'.repeat(6),SQLITE_PATH:resolve(root,'gifts.sqlite'),GIFT_PRICE_INR:'149',UPI_ID:'demo@bank',UPI_NAME:'Test merchant',SUPPORT_WHATSAPP:'919876543210'};
 let server,store,base;
 async function boot(){const app=await createApp(env);store=app.store;server=await new Promise(r=>{const s=app.app.listen(0,'127.0.0.1',()=>r(s))});base='http://127.0.0.1:'+server.address().port}
 async function stop(){if(server){await new Promise((r,j)=>server.close(e=>e?j(e):r()));server=null;await store.close()}}
 await boot();t.after(async()=>{await stop();await rm(root,{recursive:true,force:true})});
 const call=(p,o)=>fetch(base+p,o),post=(p,b,h={})=>call(p,{method:'POST',headers:{'Content-Type':'application/json',...h},body:JSON.stringify(b)});
 const wav=Buffer.alloc(844);wav.write('RIFF',0);wav.writeUInt32LE(836,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(800,40);
 const payload={recipient:'Ananya </script><script>demo</script>',sender:'Rahul',buyerContact:'+91 9876543210',recipientPhone:'+91 9000000000',year:2027,opening:'A special surprise',wishes:['Wish A','Wish B','Wish C'],letter:'My little world',closing:'Happy new year',voiceText:'A note',musicPermission:true,photoCaptions:['Coffee date'],voiceCaptions:['Voice message']};
 function makeData(p=payload){const fd=new FormData();fd.append('payload',JSON.stringify(p));return fd}
 const fd=makeData();fd.append('photos',new Blob([await readFile(resolve('public/coffee.jpg'))],{type:'image/jpeg'}),'memory.jpg');fd.append('voices',new Blob([wav],{type:'audio/wav'}),'note.wav');fd.append('song',new Blob([wav],{type:'audio/wav'}),'song.wav');
 const created=await call('/api/orders',{method:'POST',body:fd});assert.equal(created.status,201,await created.clone().text());const o=await created.json();assert.equal(o.status,'READY');assert.equal(o.price,149);assert.match(o.manageToken,/^[\w-]{43}$/);const hdr={Authorization:'Bearer '+o.manageToken},path='/api/orders/'+o.id,publicPath='/g/'+o.id;
 const locked=await call(publicPath);assert.equal(locked.status,200);assert.match(await locked.text(),/This gift is/);
 assert.equal((await call(path)).status,401);assert.equal((await call(path,{headers:{Authorization:'Bearer '+'a'.repeat(43)}})).status,404);
 assert.equal((await post(path+'/payment',{reference:'UTR12345'},hdr)).status,409);assert.equal((await call(path+'/qr',{headers:hdr})).status,403);
 const preview1=await (await post(path+'/preview',{},hdr)).json(),preview2=await (await post(path+'/preview',{},hdr)).json();
 const previewPath=new URL(preview2.previewUrl).pathname,key=previewPath.split('/').pop();
 assert.equal((await call(new URL(preview1.previewUrl).pathname)).status,403);
 const pres=await call(previewPath);assert.equal(pres.status,200);const html=await pres.text();const cfg=JSON.parse(html.match(/<script type="application\/json" id="gift-config">([\s\S]*?)<\/script>/)[1]);assert.equal(cfg.recipient,payload.recipient);assert.equal(cfg.hosted.mode,'preview');assert.equal(cfg.photos.length,1);assert.equal(cfg.voices.length,1);assert.match(cfg.song,/\/content\/p\//);assert(!html.includes(payload.recipient));assert(!html.includes(o.manageToken));assert(!('recipientPhone'in cfg));assert(!html.includes('Download personalized HTML'));
 assert.equal((await call(cfg.photos[0].src)).status,200);const range=await call(cfg.song,{headers:{Range:'bytes=0-15'}});assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,16);
 const mediaPublic=cfg.song.replace('/content/p/','/content/g/').replace('/'+key,'');assert.equal((await call(mediaPublic)).status,404);
 assert.equal((await call('/api/admin/orders')).status,401);assert.equal((await post('/api/admin/login',{password:'incorrect'})).status,401);
 const log=await post('/api/admin/login',{password:env.ADMIN_PASSWORD});assert.equal(log.status,200);const cookie=log.headers.get('set-cookie').split(';')[0],admin={Cookie:cookie,'X-Admin-Action':'1'};
 assert.equal((await post('/api/admin/orders/'+o.id+'/unlock',{confirmPayment:true,reference:'verified'},admin)).status,409);
 assert.equal((await post('/api/preview/'+o.id+'/'+key+'/complete',{})).status,200);
 assert.equal((await call(previewPath)).status,403);assert.equal((await call(cfg.song)).status,404);assert.equal((await post(path+'/preview',{},hdr)).status,409);
 let state=await (await call(path,{headers:hdr})).json();assert.equal(state.status,'PAYMENT_PENDING');
 assert.equal((await post(path+'/payment',{reference:'UTR-TEST-001'},hdr)).status,200);state=await (await call(path,{headers:hdr})).json();assert.equal(state.paymentRef,'UTR-TEST-001');
 assert.equal((await post('/api/admin/orders/'+o.id+'/unlock',{confirmPayment:true,reference:'UTR-TEST-001'},{Cookie:cookie})).status,403);
 assert.equal((await post('/api/admin/orders/'+o.id+'/unlock',{confirmPayment:false,reference:'UTR-TEST-001'},admin)).status,400);
 const list=await (await call('/api/admin/orders?status=PAYMENT_PENDING',{headers:admin})).json();assert.equal(list.orders.length,1);assert.equal(list.orders[0].payment_ref,'UTR-TEST-001');assert(!('manage_hash'in list.orders[0]));
 assert.equal((await post('/api/admin/orders/'+o.id+'/unlock',{confirmPayment:true,reference:'UTR-TEST-001'},admin)).status,200);
 state=await (await call(path,{headers:hdr})).json();assert.equal(state.status,'UNLOCKED');assert(state.unlockedAt);assert.equal(state.recipientPhone,'919000000000');
 assert.equal(await (await call(publicPath)).status,200);const unlockedHtml=await (await call(publicPath)).text();const g=JSON.parse(unlockedHtml.match(/<script type="application\/json" id="gift-config">([\s\S]*?)<\/script>/)[1]);assert.equal(g.hosted.mode,'gift');assert.equal(g.hosted.complete,null);assert.equal(g.song,mediaPublic);assert.equal((await call(g.song)).status,200);assert.equal((await call(g.photos[0].src)).status,200);
 const qr=await call(path+'/qr',{headers:hdr});assert.equal(qr.status,200);assert.equal(qr.headers.get('content-type'),'image/png');const qrExpected=await QRCode.toBuffer(state.publicUrl,{width:720,margin:3,errorCorrectionLevel:'M',color:{dark:'#21172a',light:'#ffffff'}});assert.deepEqual(Buffer.from(await qr.arrayBuffer()),qrExpected);
 const r2=await call(publicPath);assert.equal(r2.status,200);assert.equal((await post(path+'/preview',{},hdr)).status,409);assert.equal((await post(path+'/payment',{reference:'other'},hdr)).status,409);
 const invalid=makeData({...payload,musicPermission:false});invalid.append('song',new Blob([wav]),'song.wav');assert.equal((await call('/api/orders',{method:'POST',body:invalid})).status,400);
 // The database is closed and reopened, proving approval persists beyond the Node process's application lifetime.
 await stop();await boot();const reread=await (await call(path,{headers:hdr})).json();assert.equal(reread.status,'UNLOCKED');assert.equal(reread.unlockedAt,state.unlockedAt);assert.equal((await call(publicPath)).status,200);assert.equal((await call(mediaPublic)).status,200);
});
