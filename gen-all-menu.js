import fs from 'fs'

const files = fs.readdirSync('./commands').filter(f=>f.endsWith('.js')).sort()
let names=[]
for(const f of files){
  const code=fs.readFileSync('./commands/'+f,'utf8')
  const m=code.match(/name\s*:\s*["'`]([^"'`]+)["'`]/)
  if(m) names.push(m[1])
}
names=[...new Set(names)].sort()

// HIS ARRANGEMENT - groups in his order
const GROUPS=[
  ["MAIN",["menu","allmenu","allcmds","owner","ping","alive","runtime","uptime","channel","jid","pair","tqto","botinfo","botstatus","help","info"]],
  ["AI",["ai","gpt","gemini","claude","copilot","meta","simi","stormai","aivoice","chatbot","chatgpt","code-ai","dalle","imagine","imagemaker","midjourney","stablediff","character","voice-ai"]],
  ["GROUP",["add","kick","promote","demote","invite","link","revoke","gcid","gdesc","gc-icon","setppgroup","creategroup","leave","join","out","freezegc","nukegc","takegcowner","trackgcowner","take-gc","groupinfo","groupstats","setrules","getrules","demoteall","promoteall","listadmins","admins","autoapprove","autokickbot","automute","autounmute","autoreply","acceptall","rejectall","requests","autolike","autoreact","autotyping","admintracker","autoapprove2","autodelete","autoantilink","autowelcome","autogoodbye","autosetname","antibot","antibug","anticall","antidelete","antidemote","antigroupmention","antigroupstatus","antilink","antipromote","antiword","lock","unlock","close","open","antifake","antispam","antisticker","antiaudio","antiviewonce","antishare","antiflood","antibadword","notenuke","mute","unmute","warn","warnings","warnlist","warnstatus","resetwarn","ban","unban","listinactive","listonline","list-users","inactive","markuser","kickinactive","removeinactive","topactive","activelist","topmembers","msgs","checkactive","user-id","userid","users","setwelcome","setgoodbye","setwarnlimit","welcome","goodbye","rules","gstatus","setdesc","setgname","hidetag","tag","tagadmin","tagall","mention","tagonline","taginactive","tagmembers"]],
  ["OWNER",["addsudo","delsudo","listsudo","setsudo","setprefix","setpp","public","private","self","mode","setname","setinfo","broadcast","reboot","restart","shutdown","eval","update","settings","getvar","setvar","delvar","allvar","backup","deploy","plugin","install"]],
  ["DOWNLOAD",["play","ytmp3","ytmp4","yts","tiktok","ig","fb","twitter","spotify","terabox","mediafire","pinterest","capcut","song","video","mp3","mp4","audio","toaudio","tomp3"]],
  ["BUG / CYBER",["bug","ios-bug","andro-bug","group-bug","kira","kirajudge","misa","ryuk","deathbomb","deathwrite","dark","darklaw","demon","devil","rip","wasted","cyberkill","cyberkira","hack","ddos","virus","exploit","phish","sqlinject","xssattack","bruteforce","keylog","sniffer","payload","cracker","deface"]],
  ["FUN",["joke","meme","truth","dare","roast","ship","love","gay","8ball","coin","dice","slot","quiz","riddle","chess","tictactoe","hangman","games","fun"]],
  ["ANIME",["anime","waifu","neko","husbando","cosplay","megumin","shinobu","kitsune"]],
  ["TOOLS",["qr","shorten","short","unshort","tourl","url","screenshot","calc","calculate","math","binary","base64","md5","sha256","hash","pass-gen","translate","weather","wiki","tempmail","news","ip","whois","dns","portscan","ssl-check","webscan","vuln"]],
  ["TEXT / STYLE",["fancy","style","styletext","textmaker","neon","zalgo","aesthetic","ephoto","logo","attp","carbon"]],
  ["STALK",["stalk","ghstalk","igstalk","instastalk","npmstalk","ytstalk","ttstalk","gitstalk","ip","track"]],
  ["CONVERT",["toimage","toimg","tomp3","toaudio","topdf","sticker","removebg","upscale","compress","resize","rotate","trim","slowmo","reverb","bass"]],
  ["PFP / EDIT",["pfp","pp","avatar","getpp","setpp","dark-pfp","ghost-pfp","king-pfp","queen","crown","cool-pfp","fire-pfp","glow-pfp"]],
  ["SPORTS",["football","cricket","nba","f1","motogp","livescore","sports"]],
  ["MOVIES",["movie","anime-search","dailymotion"]],
]

let used=new Set()
let outGroups=[]
for(const [title,keys] of GROUPS){
  let list=names.filter(n=>{
    if(used.has(n)) return false
    return keys.some(k=> n===k || n.startsWith(k) || n.includes(k))
  })
  list.forEach(n=>used.add(n))
  if(list.length) outGroups.push([title,list])
}
// REST -> OTHERS (so NOTHING is lost)
let rest=names.filter(n=>!used.has(n))
if(rest.length) outGroups.push(["OTHERS",rest])

let total=names.length
console.log(`TOTAL: ${total} | GROUPS: ${outGroups.length}`)
outGroups.forEach(([t,l])=>console.log(t, l.length))

// BUILD MENU STRING in YOUR boxes + HIS sub-group style
// We split each group into sub-chunks of 12 for his "→ SUB" look
let menuBody=""
for(const [title,list] of outGroups){
  menuBody+=`\n> ╭════〘 *${title} MENU* 〙════⊷❍\n`
  // chunk into sub-groups
  for(let i=0;i<list.length;i+=12){
    let chunk=list.slice(i,i+12)
    let sub = i===0 ? title : `${title} ${Math.floor(i/12)+1}`
    if(list.length>12) menuBody+=`> ┃✯│→ *\\`${sub}\\`*\n`
    else menuBody+=`> ┃✯│→ *\\`${title}\\`*\n`
    for(const n of chunk) menuBody+=`> ┃✯│➣ \${prefix} *${n}*\n`
    if(i+12<list.length) menuBody+=`> ┃✯│┇ │\n`
  }
  menuBody+=`> ┃✯╰─────────────────❍\n> ╰══════════════════⊷❍\n`
}

const file=`'use strict'
import fs from 'fs'
import path from 'path'
import os from 'os'
let cachedImg=null,cachedImgTime=0,isLoadingImg=false,menuQueue=[],processingQueue=false
const userCooldown=new Map()
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms))
function getLocalImage(){const tries=['./assets/menuthumb.jpg','./assets/menu.jpg','./assets/menuthumb.png','./assets/menu.png'];for(const p of tries){try{if(fs.existsSync(p)){const s=fs.statSync(p);if(s.size>0&&s.size<800*1024)return fs.readFileSync(p)}}catch{}}return null}
async function preloadImage(){if(cachedImg)return cachedImg;if(isLoadingImg)return cachedImg;isLoadingImg=true;try{const l=getLocalImage();if(l){cachedImg=l;cachedImgTime=Date.now();isLoadingImg=false;return cachedImg}const c=new AbortController();const t=setTimeout(()=>c.abort(),4000);const r=await fetch("https://files.catbox.moe/pznw3z.jpg",{signal:c.signal});clearTimeout(t);if(r.ok){const b=Buffer.from(await r.arrayBuffer());if(b.length>0&&b.length<800*1024){cachedImg=b;cachedImgTime=Date.now()}}}catch{}isLoadingImg=false;return cachedImg}
preloadImage()
async function getMenuImage(){if(cachedImg&&(Date.now()-cachedImgTime)<3600000)return cachedImg;return await preloadImage()}
function getRealPrefix(ctx,m){if(ctx?.prefix)return ctx.prefix;if(m?.prefix)return m.prefix;try{const b=m?.message?.conversation||m?.message?.extendedTextMessage?.text||"";if(b){const mt=b.trim().match(/^(.)(menu|help|list)/i);if(mt)return mt[1]}}catch{}return global.prefix||global.botPrefix||"."}
function getRealMode(n){try{const files=[path.resolve(process.cwd(),"database",\`mode_\${n}.json\`),path.resolve(process.cwd(),"database","settings.json")];for(const f of files){if(fs.existsSync(f)){const j=JSON.parse(fs.readFileSync(f,"utf8"));const mm=j.mode||j.data?.mode||j.botMode;if(mm&&["public","private","self"].includes(String(mm).toLowerCase()))return String(mm).toUpperCase()}}}catch{}return global.botMode||global.mode||"PUBLIC"}
export default{name:"allmenu",alias:["all-menu","all","amenu"],execute:async(sock,m,ctx)=>{
const chatId=m.chat||m.key?.remoteJid||m.from;const senderId=m.sender||m.key?.participant||chatId;const incoming=ctx?.msg||m;const quotedMsg=incoming?.key?incoming:(m.key?m:undefined);const jid="120363414065055650@newsletter";
const now=Date.now();const last=userCooldown.get(senderId)||0;if(now-last<2000)return;userCooldown.set(senderId,now);setTimeout(()=>userCooldown.delete(senderId),5000);
return new Promise((resolve)=>{menuQueue.push(async()=>{try{await runMenu()}catch{}finally{resolve()}});processQueue()});
async function processQueue(){if(processingQueue)return;processingQueue=true;while(menuQueue.length>0){const job=menuQueue.shift();try{await job()}catch{};await sleep(150)}processingQueue=false}
async function runMenu(){try{
let botNum=(sock.user?.id?.split(":")[0]?.split("@")[0]||"").replace(/[^0-9]/g,"");let prefix=getRealPrefix(ctx,m);let pushuser=ctx?.msg?.pushName||m.pushName||"User";let mode=getRealMode(botNum);let ramUsed=(process.memoryUsage().heapUsed/1024/1024).toFixed(2);let ramTotal=(os.totalmem()/1024/1024/1024).toFixed(0);let d=new Date();let dateStr=\`\${String(d.getDate()).padStart(2,'0')}/\${String(d.getMonth()+1).padStart(2,'0')}/\${d.getFullYear()}\`;let dayName=d.toLocaleDateString('en-US',{weekday:'long'});let up=process.uptime();let days=Math.floor(up/86400),hrs=Math.floor((up%86400)/3600),mins=Math.floor((up%3600)/60),secs=Math.floor(up%60);
let header=\`> ╭══〘 *sᴛᴏʀᴍ ᴄʏʙᴇʀ ᴍᴅ* 〙 ══⊷❍\\n> ┃✯╭──────────────\\n> ┃✯│➣ *ᴏᴡɴᴇʀ:* *sᴛᴏʀᴍ x*\\n> ┃✯│➣ *ᴜsᴇʀ:* \${pushuser}\\n> ┃✯│➣ *ᴍᴏᴅᴇ:* \${mode}\\n> ┃✯│➣ *ʀᴀᴍ:* \${ramUsed} ᴍʙ ᴏғ \${ramTotal} ɢʙ\\n> ┃✯│➣ *ᴄᴏᴍᴍᴀɴᴅs:* ${total}\\n> ┃✯│➣ *ᴠᴇʀsɪᴏɴ:* 3.0.0\\n> ┃✯│➣ *ᴅᴀᴛᴇ:* \${dateStr}\\n> ┃✯│➣ *ᴜᴘᴛɪᴍᴇ:* \${days}d \${hrs}h \${mins}m \${secs}s\\n> ┃✯│➣ *ᴘʀᴇғɪx:* \${prefix}\\n> ┃✯│➣ *ᴅᴀʏ:* \${dayName}\\n> ┃✯╰───────────────\\n> ╰═══════════════════⊷❍\`;
let menu=\`\${header}\n${menuBody.replaceAll('`','\\`').replaceAll('${','\\${')}\n> *© ᴘᴏᴡᴇʀᴇᴅ ʙʏ _sᴛᴏʀᴍ ᴄʏʙᴇʀ ᴍᴅ_*\`;
const contextInfo={isForwarded:true,forwardingScore:999,forwardedNewsletterMessageInfo:{newsletterJid:jid,newsletterName:"sᴛᴏʀᴍ ᴄʏʙᴇʀ ᴍᴅ",serverMessageId:145}};
try{if(incoming?.key){for(const e of ["⏳️","🎗"]){try{await sock.sendMessage(chatId,{react:{text:e,key:incoming.key}});await sleep(300)}catch{}}}}catch{}
try{const img=await getMenuImage();if(img){await sock.sendMessage(chatId,{image:img,caption:menu,contextInfo},{quoted:quotedMsg});return}}catch{}
try{await sock.sendMessage(chatId,{text:menu,contextInfo},{quoted:quotedMsg});return}catch{}
try{await sock.sendMessage(chatId,{text:menu},{quoted:quotedMsg})}catch{}
}catch(e){try{await sock.sendMessage(chatId,{text:"STORM CYBER MD MENU - try again"},{quoted:quotedMsg})}catch{}}
}}
}
}
`
fs.writeFileSync('./commands/allmenu.js',file)
console.log('WROTE commands/allmenu.js')
