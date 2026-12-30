import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const sqliteSchema = `
CREATE TABLE IF NOT EXISTS gifts (
  id TEXT PRIMARY KEY, manage_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL,
  preview_hash TEXT, preview_expires INTEGER, preview_done_at INTEGER,
  price INTEGER NOT NULL, payload TEXT NOT NULL, buyer_contact TEXT NOT NULL,
  payment_ref TEXT, payment_submitted_at INTEGER, unlocked_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY, gift_id TEXT NOT NULL REFERENCES gifts(id) ON DELETE CASCADE,
  mime TEXT NOT NULL, bytes BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS media_gift ON media(gift_id);
CREATE INDEX IF NOT EXISTS gift_status ON gifts(status,created_at);
`;
const mysqlSchema = [
`CREATE TABLE IF NOT EXISTS gifts (
 id VARCHAR(40) PRIMARY KEY, manage_hash CHAR(64) NOT NULL UNIQUE, status VARCHAR(24) NOT NULL,
 preview_hash CHAR(64), preview_expires BIGINT, preview_done_at BIGINT,
 price INT NOT NULL, payload LONGTEXT NOT NULL, buyer_contact VARCHAR(40) NOT NULL,
 payment_ref VARCHAR(120), payment_submitted_at BIGINT, unlocked_at BIGINT,
 created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
 INDEX gift_status(status,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
`CREATE TABLE IF NOT EXISTS media (
 id VARCHAR(40) PRIMARY KEY, gift_id VARCHAR(40) NOT NULL,
 mime VARCHAR(100) NOT NULL, bytes LONGBLOB NOT NULL,
 INDEX media_gift(gift_id), CONSTRAINT media_gift_fk FOREIGN KEY(gift_id) REFERENCES gifts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];
export async function openStore(env=process.env) {
 if(env.DB_DRIVER==='mysql'){
   const pool=mysql.createPool({host:env.DB_HOST||'localhost',port:Number(env.DB_PORT||3306),user:env.DB_USER,password:env.DB_PASSWORD,database:env.DB_NAME,connectionLimit:5,charset:'utf8mb4',supportBigNumbers:true});
   if(!env.DB_USER||!env.DB_NAME)throw Error('Set DB_USER and DB_NAME for MySQL');
   for(const sql of mysqlSchema) await pool.query(sql);
   const adapt=conn=>({get:async(sql,p=[])=>{const [rows]=await conn.execute(sql,p);return rows[0]||null},all:async(sql,p=[])=>{const [rows]=await conn.execute(sql,p);return rows},run:async(sql,p=[])=>{const [r]=await conn.execute(sql,p);return r.affectedRows}});
   return {...adapt(pool),transaction:async fn=>{const c=await pool.getConnection();try{await c.beginTransaction();const result=await fn(adapt(c));await c.commit();return result}catch(e){await c.rollback();throw e}finally{c.release()}},close:()=>pool.end()};
 }
 const location=env.SQLITE_PATH||resolve('data/gifts.sqlite');if(location!==':memory:')mkdirSync(dirname(resolve(location)),{recursive:true});
 const db=new DatabaseSync(location);db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');db.exec(sqliteSchema);
 const direct={get:async(sql,p=[])=>db.prepare(sql).get(...p)||null,all:async(sql,p=[])=>db.prepare(sql).all(...p),run:async(sql,p=[])=>Number(db.prepare(sql).run(...p).changes)};
 // Serialize ordinary operations and transactions on this one SQLite connection.
 let tail=Promise.resolve();
 function queued(fn){const p=tail.then(fn,fn);tail=p.catch(()=>{});return p}
 return {get:(...p)=>queued(()=>direct.get(...p)),all:(...p)=>queued(()=>direct.all(...p)),run:(...p)=>queued(()=>direct.run(...p)),transaction:fn=>queued(async()=>{db.exec('BEGIN IMMEDIATE');try{const r=await fn(direct);db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}),close:()=>queued(()=>db.close())};
}
