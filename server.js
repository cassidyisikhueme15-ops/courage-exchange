require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const helmet = require('helmet');
const morgan = require('morgan');
const nodemailer = require('nodemailer');
const bcrypt = require('bcryptjs');
const cookieSession = require('cookie-session');
const Database = require('better-sqlite3');

for (const key of ['SESSION_SECRET','ENCRYPTION_KEY']) {
  if (!process.env[key] || process.env[key].length < 32) {
    console.error(`Missing/weak ${key}. Use a random value of at least 32 characters.`);
    process.exit(1);
  }
}

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const dbFile = path.resolve(process.env.DATABASE_FILE || './data/courage-exchange.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = new Database(dbFile);
db.pragma('journal_mode=WAL');
db.pragma('foreign_keys=ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 email TEXT UNIQUE NOT NULL,
 phone TEXT NOT NULL DEFAULT '',
 password_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'customer',
 email_verified INTEGER NOT NULL DEFAULT 0,
 phone_verified INTEGER NOT NULL DEFAULT 0,
 disabled INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS products(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 type TEXT NOT NULL DEFAULT 'account',
 country TEXT,
 platform TEXT,
 phone_number_enc TEXT,
 account_email_enc TEXT,
 account_password_enc TEXT,
 price INTEGER NOT NULL CHECK(price>0),
 currency TEXT NOT NULL DEFAULT 'NGN',
 status TEXT NOT NULL DEFAULT 'available',
 provider_ref TEXT,
 sold_at TEXT,
 reserved_until TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS carts(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 product_id INTEGER NOT NULL,
 quantity INTEGER NOT NULL DEFAULT 1 CHECK(quantity>0),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(user_id,product_id),
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
 FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE TABLE IF NOT EXISTS orders(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 amount INTEGER NOT NULL,
 currency TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending',
 payment_reference TEXT UNIQUE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 paid_at TEXT,
 delivered_at TEXT,
 FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS order_items(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 order_id INTEGER NOT NULL,
 product_id INTEGER NOT NULL,
 quantity INTEGER NOT NULL DEFAULT 1,
 unit_price INTEGER NOT NULL,
 product_type TEXT,
 product_name TEXT,
 product_country TEXT,
 account_email_snapshot TEXT,
 account_password_snapshot TEXT,
 FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE,
 FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,admin_id INTEGER,action TEXT NOT NULL,details TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS otp_codes(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,channel TEXT NOT NULL DEFAULT 'email',code_hash TEXT NOT NULL,expires_at TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,used INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
`);

try { db.exec("ALTER TABLE products ADD COLUMN sold_at TEXT"); } catch (_) {}
for (const col of [
  ['product_type','TEXT'],['product_name','TEXT'],['product_country','TEXT'],['account_email_snapshot','TEXT'],['account_password_snapshot','TEXT']
]) { try { db.exec(`ALTER TABLE order_items ADD COLUMN ${col[0]} ${col[1]}`); } catch (_) {} }
db.prepare("UPDATE products SET type='email' WHERE type='account'").run();

const defaults = {
  site_name:'Courage Exchange',
  tagline:'A secure, modern marketplace for digital accounts.',
  primary_color:'#2563eb',
  accent_color:'#06b6d4',
  dark_color:'#07111f',
  currency:'NGN',
  reservation_minutes:'15'
};
const putSetting = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
for (const [k,v] of Object.entries(defaults)) putSetting.run(k,v);
const settings = () => Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(x=>[x.key,x.value]));
const iso = d => new Date(d).toISOString();

function enc(value){
  if(value==null || value==='') return null;
  const key=crypto.createHash('sha256').update(process.env.ENCRYPTION_KEY).digest();
  const iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
  const ct=Buffer.concat([cipher.update(String(value),'utf8'),cipher.final()]);
  return [iv,cipher.getAuthTag(),ct].map(x=>x.toString('base64url')).join('.');
}
function dec(value){
  if(!value) return null;
  const [a,b,c]=String(value).split('.');
  const key=crypto.createHash('sha256').update(process.env.ENCRYPTION_KEY).digest();
  const decipher=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(a,'base64url'));
  decipher.setAuthTag(Buffer.from(b,'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(c,'base64url')),decipher.final()]).toString('utf8');
}
function mailer(){
  const host=process.env.SMTP_HOST;
  const port=Number(process.env.SMTP_PORT||465);
  if(!host || !process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  return nodemailer.createTransport({host,port,secure:port===465,auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS}});
}
async function sendEmailOtp(to,code){
  const transport=mailer();
  if(!transport){
    if(process.env.NODE_ENV!=='production') { console.log(`[DEV EMAIL OTP] ${to}: ${code}`); return; }
    throw new Error('Email delivery is not configured.');
  }
  const from=process.env.SMTP_FROM || process.env.SMTP_USER;
  const site=settings().site_name || 'Courage Exchange';
  await transport.sendMail({
    from,to,
    subject:`${site} email verification code`,
    text:`Your ${site} verification code is ${code}. It expires in 10 minutes. If you did not request it, ignore this message.`,
    html:`<!doctype html><html><body style="margin:0;background:#f3f7fc;font-family:Arial,sans-serif;color:#07111f"><div style="padding:36px 16px"><div style="max-width:560px;margin:auto;background:#fff;border:1px solid #dfe7f1;border-radius:24px;padding:34px;box-shadow:0 18px 50px rgba(7,17,31,.08)"><div style="font-weight:900;letter-spacing:2px;color:#2563eb;font-size:13px">COURAGE EXCHANGE</div><h1 style="margin:12px 0 8px">Verify your email</h1><p style="color:#5e7087;line-height:1.7">Use this one-time code to finish securing your Courage Exchange account.</p><div style="margin:26px 0;padding:20px;border-radius:18px;background:#edf5ff;text-align:center;font-size:34px;font-weight:900;letter-spacing:9px">${code}</div><p style="color:#708198;font-size:13px;line-height:1.6">This code expires in 10 minutes. If you did not request it, you can ignore this email.</p></div></div></body></html>`
  });
}
function seedOwner(){
  const email=String(process.env.OWNER_ADMIN_EMAIL||'').trim().toLowerCase();
  const pass=process.env.OWNER_ADMIN_PASSWORD;
  if(!email || !pass) return;
  const existing=db.prepare('SELECT id,role FROM users WHERE email=?').get(email);
  if(!existing){
    db.prepare('INSERT INTO users(email,phone,password_hash,role,email_verified) VALUES(?,?,?,?,1)')
      .run(email,process.env.OWNER_ADMIN_PHONE||'',bcrypt.hashSync(pass,12),'owner_admin');
  } else if(existing.role!=='owner_admin'){
    // If the configured owner email was previously registered as a customer,
    // promote that exact account so existing deployments do not get locked out
    // of Inventory, Orders, Customers and Appearance. Do not create a second account.
    db.prepare("UPDATE users SET role='owner_admin',email_verified=1,disabled=0 WHERE id=?").run(existing.id);
  }
}
seedOwner();

app.use(helmet({contentSecurityPolicy:false}));
app.use(morgan('tiny'));
app.use(express.json({limit:'1mb',verify:(req,res,buf)=>{req.rawBody=Buffer.from(buf)}}));
app.use(express.urlencoded({extended:true}));
const cookieSecure=String(process.env.APP_URL||'').toLowerCase().startsWith('https://');
app.use(cookieSession({name:'courage_session',keys:[process.env.SESSION_SECRET],httpOnly:true,sameSite:'lax',secure:cookieSecure,maxAge:1000*60*60*12}));
app.use(express.static(path.join(ROOT,'public')));

const buckets=new Map();
function rate(key,max,windowMs){
  const t=Date.now(); const arr=(buckets.get(key)||[]).filter(x=>x>t-windowMs);
  if(arr.length>=max){buckets.set(key,arr);return {ok:false,retryAfter:Math.max(1,Math.ceil((arr[0]+windowMs-t)/1000))};}
  arr.push(t); buckets.set(key,arr); return {ok:true,retryAfter:0};
}
function allowRate(req,res,key,max,windowMs,message){
  const r=rate(key,max,windowMs);
  if(!r.ok){res.set('Retry-After',String(r.retryAfter));res.status(429).json({error:message||'Too many requests. Please try again later.',retryAfter:r.retryAfter});return false;}
  return true;
}
function currentUser(req){
  if(!req.session?.userId) return null;
  return db.prepare('SELECT id,email,phone,role,email_verified,disabled,created_at FROM users WHERE id=?').get(req.session.userId);
}
function auth(req,res,next){const u=currentUser(req);if(!u||u.disabled)return res.status(401).json({error:'Authentication required'});req.user=u;next();}
function admin(req,res,next){
  let u=currentUser(req);
  const configuredOwner=String(process.env.OWNER_ADMIN_EMAIL||'').trim().toLowerCase();
  if(u && configuredOwner && u.email===configuredOwner && u.role!=='owner_admin'){
    db.prepare("UPDATE users SET role='owner_admin',email_verified=1,disabled=0 WHERE id=?").run(u.id);
    u=currentUser(req);
  }
  if(!u||u.disabled||!['owner_admin','sub_admin_1','sub_admin_2'].includes(u.role))return res.status(403).json({error:'Admin access required'});
  req.user=u;next();
}
function owner(req,res,next){admin(req,res,()=>req.user.role==='owner_admin'?next():res.status(403).json({error:'Owner access required'}));}
function audit(u,action,details=''){db.prepare('INSERT INTO audit_logs(admin_id,action,details) VALUES(?,?,?)').run(u.id,action,details);}
function expire(){
  db.prepare("UPDATE products SET status='available',reserved_until=NULL WHERE status='reserved' AND reserved_until IS NOT NULL AND reserved_until<?").run(iso(new Date()));
  db.prepare("DELETE FROM products WHERE status='sold' AND sold_at IS NOT NULL AND sold_at<?").run(iso(new Date(Date.now()-30*60*1000)));
  db.prepare("UPDATE orders SET status='expired' WHERE status='pending' AND created_at<?").run(iso(new Date(Date.now()-30*60*1000)));
}
setInterval(expire,60000).unref(); expire();

app.get('/api/health',(req,res)=>res.json({ok:true,service:'courage-exchange'}));
app.get('/api/config',(req,res)=>res.json(settings()));
app.get('/api/me',(req,res)=>res.json({user:currentUser(req)}));
app.get('/api/session-status',(req,res)=>{const u=currentUser(req);res.json({authenticated:!!u,role:u?.role||null,email:u?.email||null,secureCookie:cookieSecure});});

app.post('/api/register',async(req,res)=>{
  if(!allowRate(req,res,'reg:'+req.ip,5,3600000,'Too many registration attempts. Please try again later.'))return;
  const email=String(req.body.email||'').trim().toLowerCase();
  const phone=String(req.body.phone||'').trim();
  const password=String(req.body.password||'');
  if(!email||!/^\S+@\S+\.\S+$/.test(email)||password.length<8)return res.status(400).json({error:'Enter a valid email and a password of at least 8 characters.'});
  try{
    const r=db.prepare('INSERT INTO users(email,phone,password_hash) VALUES(?,?,?)').run(email,phone,bcrypt.hashSync(password,12));
    req.session.userId=r.lastInsertRowid;
    const code=String(crypto.randomInt(100000,1000000));
    db.prepare('INSERT INTO otp_codes(user_id,channel,code_hash,expires_at) VALUES(?,?,?,?)').run(r.lastInsertRowid,'email',bcrypt.hashSync(code,10),iso(new Date(Date.now()+10*60*1000)));
    try{await sendEmailOtp(email,code);}catch(e){db.prepare('DELETE FROM otp_codes WHERE user_id=?').run(r.lastInsertRowid);db.prepare('DELETE FROM users WHERE id=?').run(r.lastInsertRowid);return res.status(502).json({error:e.message});}
    res.json({ok:true,user:currentUser(req),verificationRequired:true});
  }catch(e){res.status(409).json({error:'That email is already registered.'});}
});

app.post('/api/login',(req,res)=>{
  if(!allowRate(req,res,'login:'+req.ip,8,900000,'Too many login attempts. Please wait before trying again.'))return;
  const email=String(req.body.email||'').trim().toLowerCase();
  const u=db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if(!u||u.disabled||!bcrypt.compareSync(String(req.body.password||''),u.password_hash))return res.status(401).json({error:'Invalid login details.'});
  req.session.userId=u.id;
  res.json({ok:true,user:currentUser(req),verificationRequired:!u.email_verified});
});
app.post('/api/logout',(req,res)=>{req.session=null;res.json({ok:true})});

app.post('/api/otp/request',auth,async(req,res)=>{
  if(req.user.email_verified)return res.json({ok:true,alreadyVerified:true});
  if(!allowRate(req,res,`otp:${req.user.id}`,3,900000,'Too many OTP requests. Please wait before requesting another code.'))return;
  const code=String(crypto.randomInt(100000,1000000));
  db.prepare('UPDATE otp_codes SET used=1 WHERE user_id=? AND channel=\'email\' AND used=0').run(req.user.id);
  db.prepare('INSERT INTO otp_codes(user_id,channel,code_hash,expires_at) VALUES(?,?,?,?)').run(req.user.id,'email',bcrypt.hashSync(code,10),iso(new Date(Date.now()+10*60*1000)));
  try{await sendEmailOtp(req.user.email,code);res.json({ok:true,message:'Verification code sent to your email.'});}catch(e){res.status(502).json({error:e.message});}
});
app.post('/api/otp/verify',auth,(req,res)=>{
  const code=String(req.body.code||'').trim();
  const row=db.prepare("SELECT * FROM otp_codes WHERE user_id=? AND channel='email' AND used=0 ORDER BY id DESC LIMIT 1").get(req.user.id);
  if(!row)return res.status(400).json({error:'No active email verification code. Request a new one.'});
  if(new Date(row.expires_at)<new Date())return res.status(400).json({error:'That code has expired. Request a new one.'});
  if(row.attempts>=5)return res.status(429).json({error:'Too many incorrect attempts. Request a new code.'});
  if(!bcrypt.compareSync(code,row.code_hash)){db.prepare('UPDATE otp_codes SET attempts=attempts+1 WHERE id=?').run(row.id);return res.status(400).json({error:'Incorrect verification code.'});}
  db.prepare('UPDATE otp_codes SET used=1 WHERE id=?').run(row.id);
  db.prepare('UPDATE users SET email_verified=1 WHERE id=?').run(req.user.id);
  res.json({ok:true,user:currentUser(req)});
});

function publicProduct(p){return {id:p.id,type:p.type==='service'?'service':'email',country:p.country,platform:p.platform,price:p.price,currency:p.currency,status:p.status,created_at:p.created_at,sold_at:p.sold_at||null};}
app.get('/api/products',(req,res)=>{
  expire();
  const rows=db.prepare("SELECT * FROM products WHERE type IN ('email','service','account') AND (status='available' OR (status='sold' AND sold_at IS NOT NULL AND sold_at>=?)) ORDER BY id DESC").all(iso(new Date(Date.now()-30*60*1000)));
  res.json({products:rows.map(publicProduct)});
});

app.post('/api/cart',auth,(req,res)=>{
  if(!allowRate(req,res,`cart:${req.user.id}`,30,60000,'Too many cart requests. Please slow down and try again.'))return;
  if(!req.user.email_verified)return res.status(403).json({error:'Verify your email before shopping.'});
  const id=Number(req.body.productId); const p=db.prepare("SELECT id,status,type FROM products WHERE id=?").get(id);
  if(!p||!['email','service','account'].includes(p.type)||p.status!=='available')return res.status(409).json({error:'That item is no longer available.'});
  db.prepare('INSERT INTO carts(user_id,product_id,quantity) VALUES(?,?,1) ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=quantity+1').run(req.user.id,id);
  res.json({ok:true});
});
app.get('/api/cart',auth,(req,res)=>{
  const rows=db.prepare("SELECT c.product_id,c.quantity,p.type,p.country,p.platform,p.price,p.currency,p.status FROM carts c JOIN products p ON p.id=c.product_id WHERE c.user_id=? AND p.type IN ('email','service','account')").all(req.user.id).filter(x=>x.status==='available');
  res.json({items:rows});
});
app.delete('/api/cart/:id',auth,(req,res)=>{db.prepare('DELETE FROM carts WHERE user_id=? AND product_id=?').run(req.user.id,Number(req.params.id));res.json({ok:true})});
app.post('/api/cart/:id/decrement',auth,(req,res)=>{const id=Number(req.params.id);const row=db.prepare('SELECT quantity FROM carts WHERE user_id=? AND product_id=?').get(req.user.id,id);if(!row)return res.status(404).json({error:'Cart item not found.'});if(row.quantity<=1)db.prepare('DELETE FROM carts WHERE user_id=? AND product_id=?').run(req.user.id,id);else db.prepare('UPDATE carts SET quantity=quantity-1 WHERE user_id=? AND product_id=?').run(req.user.id,id);res.json({ok:true})});

function cartRows(uid){return db.prepare("SELECT c.product_id,c.quantity,p.type,p.country,p.platform,p.price,p.currency,p.status FROM carts c JOIN products p ON p.id=c.product_id WHERE c.user_id=? AND p.type IN ('email','service','account')").all(uid).filter(x=>x.status==='available');}
app.post('/api/checkout/initialize',auth,async(req,res)=>{
  if(!allowRate(req,res,`checkout:${req.user.id}`,4,60000,'Too many checkout attempts. Please wait a moment before trying again.'))return;
  if(!req.user.email_verified)return res.status(403).json({error:'Verify your email before checkout.'});
  const rows=cartRows(req.user.id); if(!rows.length)return res.status(400).json({error:'Your cart is empty.'});
  const duplicates=rows.filter(x=>x.quantity>1).map(x=>({product_id:x.product_id,name:x.platform,country:x.country,quantity:x.quantity}));
  const confirmed=String(req.body.confirmDuplicate||'')==='true';
  if(duplicates.length && !confirmed)return res.status(409).json({code:'DUPLICATE_ITEM',error:'Your cart contains duplicate items.',duplicates});
  if(duplicates.length && confirmed){
    // A marketplace listing represents one unique digital account. Confirmation means the customer accepts the duplicate warning; only one copy of each unique listing is charged and delivered.
    for(const d of duplicates) db.prepare('UPDATE carts SET quantity=1 WHERE user_id=? AND product_id=?').run(req.user.id,d.product_id);
  }
  const rowsAfter=cartRows(req.user.id);
  const checkoutRows=confirmed&&duplicates.length?rowsAfter:rows;
  const currency=checkoutRows[0].currency; if(checkoutRows.some(x=>x.currency!==currency))return res.status(400).json({error:'All cart items must use the same currency.'});
  const total=checkoutRows.reduce((a,x)=>a+x.price,0);
 const ref=`CE-${Date.now()}-${crypto.randomBytes(5).toString('hex')}`;
  const reservationMinutes=Number(settings().reservation_minutes||15);
  let orderId;
  try{
    orderId=db.transaction(()=>{
      for(const x of checkoutRows){const p=db.prepare('SELECT status FROM products WHERE id=?').get(x.product_id);if(!p||p.status!=='available')throw new Error('An account became unavailable. Refresh your cart.');}
      const o=db.prepare('INSERT INTO orders(user_id,amount,currency,status,payment_reference) VALUES(?,?,?,?,?)').run(req.user.id,total,currency,'pending',ref);
      for(const x of checkoutRows){const p=db.prepare('SELECT * FROM products WHERE id=?').get(x.product_id);db.prepare('INSERT INTO order_items(order_id,product_id,quantity,unit_price,product_type,product_name,product_country,account_email_snapshot,account_password_snapshot) VALUES(?,?,?,?,?,?,?,?,?)').run(o.lastInsertRowid,x.product_id,1,x.price,p.type==='service'?'service':'email',p.platform,p.country,p.account_email_enc,p.account_password_enc);db.prepare("UPDATE products SET status='reserved',reserved_until=? WHERE id=? AND status='available'").run(iso(new Date(Date.now()+reservationMinutes*60000)),x.product_id);}
      return o.lastInsertRowid;
    })();
  }catch(e){return res.status(409).json({error:e.message});}
  if(!process.env.PAYSTACK_SECRET_KEY)return res.json({ok:true,orderId,total,currency,paystackConfigured:false,reference:ref});
  try{
    const body={email:req.user.email,amount:String(total*100),currency,reference:ref,callback_url:`${String(process.env.APP_URL||'').replace(/\/$/,'')}/?payment=complete&reference=${encodeURIComponent(ref)}`,metadata:{order_id:orderId,user_id:req.user.id}};
    const r=await fetch('https://api.paystack.co/transaction/initialize',{method:'POST',headers:{Authorization:`Bearer ${process.env.PAYSTACK_SECRET_KEY}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const j=await r.json(); if(!r.ok||!j.status)throw new Error(j.message||'Paystack initialization failed.');
    res.json({ok:true,orderId,total,currency,paystackConfigured:true,authorization_url:j.data.authorization_url,access_code:j.data.access_code,reference:j.data.reference});
  }catch(e){
    db.transaction(()=>{db.prepare("UPDATE products SET status='available',reserved_until=NULL WHERE reserved_until IS NOT NULL AND id IN (SELECT product_id FROM order_items WHERE order_id=?)").run(orderId);db.prepare("UPDATE orders SET status='cancelled' WHERE id=? AND status='pending'").run(orderId)})();
    res.status(502).json({error:e.message});
  }
});

function fulfill(reference){
  const order=db.prepare('SELECT * FROM orders WHERE payment_reference=?').get(reference);
  if(!order)return {ok:false,error:'Order not found.'};
  if(order.status==='paid'||order.status==='delivered')return {ok:true,already:true,orderId:order.id};
  return db.transaction(()=>{
    const items=db.prepare('SELECT * FROM order_items WHERE order_id=?').all(order.id);
    for(const item of items){
      const p=db.prepare('SELECT * FROM products WHERE id=?').get(item.product_id);
      if(!p||!['available','reserved'].includes(p.status))throw new Error('An inventory item is no longer available.');
      db.prepare("UPDATE products SET status='sold',reserved_until=NULL,sold_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('available','reserved')").run(item.product_id);
    }
    db.prepare("UPDATE orders SET status='paid',paid_at=CURRENT_TIMESTAMP,delivered_at=CURRENT_TIMESTAMP WHERE id=?").run(order.id);
    db.prepare('DELETE FROM carts WHERE user_id=?').run(order.user_id);
    return {ok:true,orderId:order.id};
  })();
}
async function verifyPaystack(reference,expectedOrder){
  if(!process.env.PAYSTACK_SECRET_KEY)throw new Error('Paystack is not configured.');
  const r=await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,{headers:{Authorization:`Bearer ${process.env.PAYSTACK_SECRET_KEY}`}});
  const j=await r.json(); if(!r.ok||!j.status)throw new Error(j.message||'Payment verification failed.');
  if(j.data.status!=='success' || Number(j.data.amount)!==expectedOrder.amount*100 || String(j.data.currency)!==String(expectedOrder.currency))throw new Error('Payment was not verified for the expected amount.');
  return fulfill(reference);
}
app.get('/api/payments/verify/:reference',auth,async(req,res)=>{
  const order=db.prepare('SELECT * FROM orders WHERE payment_reference=? AND user_id=?').get(req.params.reference,req.user.id);
  if(!order)return res.status(404).json({error:'Order not found.'});
  try{const result=await verifyPaystack(req.params.reference,order);res.json({ok:true,orderId:result.orderId,status:'paid'});}catch(e){res.status(400).json({error:e.message});}
});
app.post('/api/paystack/webhook',(req,res)=>{
  const sig=String(req.headers['x-paystack-signature']||'');
  if(!process.env.PAYSTACK_SECRET_KEY||!sig||!req.rawBody)return res.sendStatus(400);
  const hash=crypto.createHmac('sha512',process.env.PAYSTACK_SECRET_KEY).update(req.rawBody).digest('hex');
  if(hash.length!==sig.length || !crypto.timingSafeEqual(Buffer.from(hash),Buffer.from(sig)))return res.sendStatus(401);
  res.sendStatus(200);
  if(req.body?.event==='charge.success'){
    const d=req.body.data; const order=db.prepare('SELECT * FROM orders WHERE payment_reference=?').get(d.reference);
    if(order && Number(d.amount)===order.amount*100 && String(d.currency)===String(order.currency)){try{fulfill(d.reference);}catch(e){console.error('Webhook fulfillment:',e.message);}}
  }
});

app.get('/api/my-orders',auth,(req,res)=>{
  const orders=db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC').all(req.user.id);
  const out=orders.map(o=>{const items=db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id).map(x=>({product_id:x.product_id,type:x.product_type||'email',country:x.product_country,platform:x.product_name,quantity:x.quantity,unit_price:x.unit_price,provider_ref:null,details:(o.status==='paid'||o.status==='delivered')?{account_email:dec(x.account_email_snapshot),account_password:dec(x.account_password_snapshot)}:null}));return {...o,items};});
  res.json({orders:out});
});

app.get('/api/admin/products',admin,(req,res)=>{
  const rows=db.prepare("SELECT * FROM products WHERE type IN ('email','service','account') ORDER BY id DESC").all().map(p=>({...publicProduct(p),provider_ref:p.provider_ref}));
  res.json({products:rows});
});
app.post('/api/admin/products',admin,(req,res)=>{
  const {type,country,platform,accountEmail,accountPassword,price,currency,providerRef}=req.body;
  const productType=['email','service'].includes(String(type))?String(type):'';
  if(!productType||!country||!platform||!accountEmail||!accountPassword||!price||Number(price)<=0)return res.status(400).json({error:'Choose Email or Service and provide country, name, login details and price.'});
  const r=db.prepare('INSERT INTO products(type,country,platform,account_email_enc,account_password_enc,price,currency,provider_ref) VALUES(?,?,?,?,?,?,?,?)').run(productType,String(country).trim(),String(platform).trim(),enc(accountEmail),enc(accountPassword),Math.round(Number(price)),currency||settings().currency,providerRef||null);
  audit(req.user,'product.create',`product=${r.lastInsertRowid}`);res.json({ok:true,id:r.lastInsertRowid});
});
app.post('/api/admin/products/:id/archive',admin,(req,res)=>{db.prepare("UPDATE products SET status='archived',reserved_until=NULL WHERE id=? AND status NOT IN ('sold','archived')").run(Number(req.params.id));audit(req.user,'product.archive',`product=${req.params.id}`);res.json({ok:true})});
app.post('/api/admin/products/:id/unarchive',admin,(req,res)=>{db.prepare("UPDATE products SET status='available',reserved_until=NULL WHERE id=? AND status='archived'").run(Number(req.params.id));audit(req.user,'product.unarchive',`product=${req.params.id}`);res.json({ok:true})});
app.delete('/api/admin/products/:id',admin,(req,res)=>{const id=Number(req.params.id);const p=db.prepare("SELECT id,status FROM products WHERE id=? AND type IN ('email','service','account')").get(id);if(!p)return res.status(404).json({error:'Inventory item not found.'});if(p.status==='sold')return res.status(409).json({error:'Sold inventory remains visible as SOLD for 30 minutes, then is automatically removed.'});if(p.status==='reserved')return res.status(409).json({error:'Reserved inventory cannot be removed until the reservation expires.'});db.prepare('DELETE FROM products WHERE id=?').run(id);audit(req.user,'product.delete',`product=${id}`);res.json({ok:true})});

app.get('/api/admin/stats',admin,(req,res)=>{
  const stats={
    customers:db.prepare("SELECT COUNT(*) n FROM users WHERE role='customer'").get().n,
    activeInventory:db.prepare("SELECT COUNT(*) n FROM products WHERE status='available'").get().n,
    soldRecently:db.prepare("SELECT COUNT(*) n FROM products WHERE status='sold' AND sold_at>=?").get(iso(new Date(Date.now()-30*60*1000))).n,
    paidOrders:db.prepare("SELECT COUNT(*) n FROM orders WHERE status IN ('paid','delivered')").get().n,
    revenue:db.prepare("SELECT COALESCE(SUM(amount),0) n FROM orders WHERE status IN ('paid','delivered')").get().n
  };
  res.json({stats});
});
app.get('/api/admin/audit',admin,(req,res)=>res.json({logs:db.prepare("SELECT a.*,u.email FROM audit_logs a LEFT JOIN users u ON u.id=a.admin_id ORDER BY a.id DESC LIMIT 100").all()}));
app.post('/api/admin/customers/:id/toggle',admin,(req,res)=>{const id=Number(req.params.id);const u=db.prepare('SELECT id,role,disabled FROM users WHERE id=?').get(id);if(!u)return res.status(404).json({error:'Customer not found.'});if(u.role==='owner_admin')return res.status(403).json({error:'The owner account cannot be disabled.'});db.prepare('UPDATE users SET disabled=? WHERE id=?').run(u.disabled?0:1,id);audit(req.user,u.disabled?'customer.enable':'customer.disable',`customer=${id}`);res.json({ok:true,disabled:!u.disabled});});

app.get('/api/admin/orders',admin,(req,res)=>res.json({orders:db.prepare('SELECT o.*,u.email,u.phone FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.id DESC').all()}));
app.get('/api/admin/customers',admin,(req,res)=>res.json({customers:db.prepare('SELECT id,email,phone,role,email_verified,disabled,created_at FROM users ORDER BY id DESC').all()}));
app.get('/api/admin/customers/:id/details',admin,(req,res)=>{const user=db.prepare('SELECT id,email,phone,role,email_verified,disabled,created_at FROM users WHERE id=?').get(Number(req.params.id));if(!user)return res.status(404).json({error:'Customer not found.'});const orders=db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC').all(user.id);const purchases=orders.flatMap(o=>db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id).map(x=>({order_id:o.id,status:o.status,paid_at:o.paid_at,price:x.unit_price,currency:o.currency,location:x.product_country,category:x.product_type==='service'?'Service':'Email',name:x.product_name,account_email:dec(x.account_email_snapshot),account_password:dec(x.account_password_snapshot),provider_ref:null})));res.json({customer:user,purchases});});
app.post('/api/admin/settings',admin,(req,res)=>{for(const [k,v] of Object.entries(req.body||{}))if(['site_name','tagline','primary_color','accent_color','dark_color','currency','reservation_minutes'].includes(k))db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,String(v));audit(req.user,'settings.update');res.json({settings:settings()})});
app.post('/api/admin/settings/reset',admin,(req,res)=>{for(const [k,v] of Object.entries(defaults))db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,String(v));audit(req.user,'settings.reset');res.json({settings:settings()})});
app.post('/api/admin/password',admin,(req,res)=>{const r=db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.user.id);if(!bcrypt.compareSync(String(req.body.currentPassword||''),r.password_hash))return res.status(400).json({error:'Current password is incorrect.'});if(String(req.body.newPassword||'').length<8)return res.status(400).json({error:'New password must be at least 8 characters.'});db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(req.body.newPassword,12),req.user.id);res.json({ok:true})});


app.post('/api/assistant',async (req,res)=>{
  const qRaw=String(req.body?.message||'').trim();
  const q=qRaw.toLowerCase();
  if(!q)return res.status(400).json({error:'Ask a Courage Exchange question.'});
  if(!allowRate(req,res,'assistant:'+req.ip,30,60000,'The Courage Exchange Assistant is receiving requests too quickly. Please wait a moment.'))return;
  function calc(text){
    const m=text.replace(/,/g,'').match(/-?\d+(?:\.\d+)?(?:\s*[+\-*/%]\s*-?\d+(?:\.\d+)?)+/);
    if(!m)return null; const expr=m[0]; if(!/^[0-9+\-*/%.\s]+$/.test(expr))return null;
    try{const value=Function('"use strict";return ('+expr+')')();return Number.isFinite(value)?'The answer is '+value+'.':null}catch{return null;}
  }
  const c=calc(qRaw); if(c)return res.json({answer:c,source:'local'});
  const names={naira:'NGN',nairas:'NGN',ngn:'NGN',dollar:'USD',dollars:'USD',usd:'USD',euro:'EUR',euros:'EUR',eur:'EUR',pound:'GBP',pounds:'GBP',gbp:'GBP'};
  const symbols={NGN:'₦',USD:'$',EUR:'€',GBP:'£'};
  const fallbackRatesFromUSD={USD:1,NGN:1360,EUR:0.85,GBP:0.74};
  let fxCache={at:0,rates:null};
  async function getLiveRates(){
    const now=Date.now();
    if(fxCache.rates && now-fxCache.at<15*60*1000)return fxCache.rates;
    try{
      const r=await fetch('https://open.er-api.com/v6/latest/USD',{headers:{accept:'application/json'}});
      if(!r.ok)throw new Error('FX provider returned '+r.status);
      const j=await r.json();
      if(j.result!=='success'||!j.rates)throw new Error('FX provider returned no rates');
      fxCache={at:now,rates:j.rates};
      return j.rates;
    }catch(e){
      console.warn('Live FX lookup failed:',e.message);
      return fallbackRatesFromUSD;
    }
  }
  if(/convert|currency|exchange rate|how much/.test(q)){
    const m=qRaw.match(/([0-9][0-9,.]*)\s*(ngn|usd|eur|gbp|naira|nairas|dollar|dollars|euro|euros|pound|pounds)/i);
    const to=q.match(/(?:to|into|in)\s+(ngn|usd|eur|gbp|naira|nairas|dollar|dollars|euro|euros|pound|pounds)/i);
    if(m&&to){
      const from=names[m[2].toLowerCase()], dest=names[to[1].toLowerCase()], amount=Number(m[1].replace(/,/g,''));
      if(Number.isFinite(amount)&&amount>0){
        const rates=await getLiveRates();
        const fromRate=Number(rates[from]||fallbackRatesFromUSD[from]);
        const destRate=Number(rates[dest]||fallbackRatesFromUSD[dest]);
        const result=amount/fromRate*destRate;
        const live=rates!==fallbackRatesFromUSD;
        const sourceNote=live?'using a current exchange rate.':'using a fallback approximate rate because the live rate service was unavailable.';
        return res.json({answer:`Approximately ${symbols[dest]}${result.toLocaleString(undefined,{maximumFractionDigits:2})}, ${sourceNote}`,source:'currency-rate'});
      }
    }
  }
  const answers=[
    [/who (created|made|owns)|creator|owner/, 'Courage Exchange is a digital marketplace operated by PowerWeb. The site footer lists PowerWeb as the creator and provides the contact email cassidyisikhueme15@gmail.com.'],
    [/otp|verification|verify.*email|email.*code/, 'Courage Exchange uses email OTP verification. A 6-digit code is sent to the account email, expires after 10 minutes, and email is the only OTP channel. Check Inbox, Spam, Promotions, or Junk.'],
    [/market|marketplace|buy|product|service/, 'The marketplace contains Email and Service listings. Use the search bar and category or currency filters to find available items.'],
    [/duplicate|same item|twice/, 'If an item is already in the cart, Courage Exchange shows a duplicate warning. You can Remove duplicate or Proceed. Proceed then asks you to confirm again with I am sure or Not sure.'],
    [/payment|paystack|checkout/, 'Checkout requires a verified email. Payment is processed through the configured Paystack account. Purchased details are released only after successful server-side payment confirmation.'],
    [/purchase|order|credential|password|delivery/, 'After successful payment, the purchase appears in My Purchases with the purchased item details and credentials.'],
    [/currency|ngn|usd|gbp|eur/, 'Marketplace listings display their currency and can be filtered by currency. The cart must use one currency at a time. I can also perform currency conversions using a current exchange-rate service without OpenAI.'],
    [/admin|inventory|customer|appearance/, 'Admins can manage inventory, archive or restore listings, review orders, manage customers, view purchase details, change appearance with live preview, and inspect marketplace statistics.'],
    [/privacy|terms|policy/, 'Courage Exchange has Privacy Policy and Terms & Conditions pages covering account security, verification, payments, delivery, acceptable use, and site operation.'],
    [/30 ?minutes|sold/, 'After a successful purchase, the listing is shown as SOLD in the marketplace for 30 minutes and is then automatically removed.'],
    [/search|find.*service/, 'Use the Marketplace search bar to search by service name, email listing name, country, or related listing text.'],
    [/hello|hi|hey/, 'Hello. I am the Courage Exchange Assistant. I can help with the marketplace, verification, checkout, purchases, payments, duplicates, currencies, and site policies.']
  ];
  const hit=answers.find(([re])=>re.test(q));
  res.json({answer:hit?hit[1]:'I only answer questions about Courage Exchange. I can also perform basic arithmetic and currency conversions using a current exchange-rate service.',source:'local'});
});

app.get('/api/legal/:kind',(req,res)=>{
  const privacy=req.params.kind==='privacy';
  const title=privacy?'Privacy Policy':'Terms & Conditions';
  const html=privacy?`
    <p><strong>Last updated: October 6, 2026.</strong> This policy explains how Courage Exchange collects, uses, protects and shares information when you use the marketplace.</p>
    <h2>1. Information we collect</h2><p>We may collect your name or account identifier, email address, optional phone number, login credentials in protected form, order history, payment references, device/security information and information you provide while using the service.</p>
    <h2>2. Email verification</h2><p>We use email verification codes to confirm account ownership. Verification messages are sent through the configured email provider. We do not use SMS OTP for customer account verification in this version.</p>
    <h2>3. Payments</h2><p>Payments are processed through the configured payment provider. Courage Exchange should not store full card numbers or payment authentication secrets. We retain transaction references, amounts, status and order information needed to operate the marketplace.</p>
    <h2>4. Inventory and delivery</h2><p>Digital inventory credentials are protected with encryption at rest and are disclosed to the purchaser only after successful server-side payment confirmation for the relevant order.</p>
    <h2>5. How we use information</h2><p>We use information to create accounts, verify email addresses, process orders, provide purchased inventory, prevent fraud and abuse, maintain security, provide customer support and comply with legal obligations.</p>
    <h2>6. Sharing</h2><p>Information may be shared with service providers that help operate the site, such as payment and email providers, only as needed for the service. We do not sell customer passwords.</p>
    <h2>7. Security</h2><p>We use password hashing, encrypted inventory fields, HTTPS and server-side payment verification. No internet service can promise absolute security.</p>
    <h2>8. Retention and deletion</h2><p>We retain records for as long as reasonably necessary for account operation, fraud prevention, accounting, disputes and legal obligations. Requests to access or correct personal information can be made through the service's support contact.</p>
    <h2>9. Children's privacy</h2><p>The service is intended for adults and lawful business use. Do not create an account if you are not legally permitted to use the service in your jurisdiction.</p>
    <h2>10. Changes</h2><p>We may update this policy when the service changes. The current version will be published on this page.</p>` : `
    <p><strong>Last updated: October 6, 2026.</strong> These terms govern use of the Courage Exchange marketplace.</p>
    <h2>1. Acceptable use</h2><p>You may use Courage Exchange only for lawful purposes and only with products you are authorized to buy, sell or use. Fraud, impersonation, unauthorized access, credential theft, abuse of third-party services and attempts to bypass authentication controls are prohibited.</p>
    <h2>2. Accounts</h2><p>You are responsible for keeping your login credentials secure and for activity performed through your account. Email verification may be required before shopping or checkout.</p>
    <h2>3. Products</h2><p>Product listings should accurately describe the digital inventory offered. Availability can change before payment. A product is not considered sold until payment is successfully confirmed.</p>
    <h2>4. Checkout and payment</h2><p>Orders are submitted through the checkout flow. Payment is processed by the configured payment provider. Courage Exchange uses server-side verification before releasing purchased inventory.</p>
    <h2>5. Delivery</h2><p>After successful payment confirmation, eligible purchased account details are made available in the customer's purchase record. Customers must protect those details after delivery.</p>
    <h2>6. Refunds and disputes</h2><p>Refunds, replacements and disputes are handled according to the seller's published refund policy and applicable law. A payment may be investigated before any refund or replacement is issued.</p>
    <h2>7. Prohibited products and conduct</h2><p>Do not list or purchase stolen, compromised, fraudulent or unlawfully obtained accounts. Do not use products to impersonate another person, bypass security, or violate the rules of a third-party platform.</p>
    <h2>8. Service availability</h2><p>We may modify, suspend or discontinue parts of the service for maintenance, security or operational reasons.</p>
    <h2>9. Liability</h2><p>To the extent permitted by law, Courage Exchange is not responsible for losses caused by misuse of purchased credentials, third-party platform changes, unauthorized activity by a customer, or interruptions outside reasonable control.</p>
    <h2>10. Changes to these terms</h2><p>Updated terms will be published on this page. Continued use after an update constitutes acceptance to the extent permitted by law.</p>`;
  res.json({title,html});
});

app.get('*',(req,res)=>res.sendFile(path.join(ROOT,'public','index.html')));
app.listen(PORT, '0.0.0.0', () => console.log(`Courage Exchange listening on port ${PORT}`));
