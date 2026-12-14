import axios from 'axios';
import { exec } from 'child_process'
import fs from 'fs'
import path from 'path'
const run = (cmd) => new Promise((res) => exec(cmd, { maxBuffer: 1024*1024*500, timeout: 120000 }, (e, stdout, stderr) => res({ ok: !e, out: stdout, err: stderr || '' })))
export default{
name:"play2",
execute: async(sock,m,args)=>{
let query=args.join(" ")
if(!query) return m.reply("ᴜsᴀɢᴇ:.ᴘʟᴀʏ2 ғᴀᴅᴇᴅ")
await sock.sendMessage(m.chat,{react:{text:"🎵",key:m.key}})
try{
const sr = await run(`yt-dlp --flat-playlist -J "ytsearch1:${query.replace(/"/g,'')}"`)
const j = JSON.parse(sr.out); const e = (j.entries||[])[0]
if(!e) return m.reply("ɴᴏ ʀᴇsᴜʟᴛs")
let video={ title:e.title, url:e.url||e.webpage_url, author:{name:e.uploader||'ᴜɴᴋɴᴏᴡɴ'}, timestamp:e.duration?`${Math.floor(e.duration/60)}:${String(Math.floor(e.duration%60)).padStart(2,'0')}`:'ᴜɴᴋɴᴏᴡɴ', thumbnail:e.thumbnails?.[e.thumbnails.length-1]?.url }
let cap=`╔══「ᴄʏʙᴇʀ ᴍᴅ ᴍᴜsɪᴄ」══❒*
║ ★╭═══════════════●○◇
║ ★┃ ᴛɪᴛʟᴇ : ${video.title}
║ ★┃ ᴀʀᴛɪsᴛ : ${video.author.name}
║ ★┃ ᴅᴜʀᴀᴛɪᴏɴ : ${video.timestamp}
║ ★┃ ʙᴏᴛ ɴᴀᴍᴇ : sᴛᴏʀᴍ ᴄʏʙᴇʀ ᴍᴅ
║ ★╰══════════════════════●○◇
╚═════════════════════════❒*
> ᴘᴏᴡᴇʀᴇᴅ ʙʏ sᴛᴏʀᴍ x`
await sock.sendMessage(m.chat,{image:{url:video.thumbnail},caption:cap},{quoted:m})
let dl=null
try{ let r=await axios.get(`https://api.davidcyriltech.my.id/download/ytmp3?url=${video.url}`); dl=r.data.result?.downloadUrl || r.data.download_url }catch{}
if(!dl){ try{ let r=await axios.get(`https://api.dreaded.site/api/ytdl/audio?url=${video.url}`); dl=r.data?.result?.download }catch{} }
if(!dl){
  const tempDir = path.join(process.cwd(), 'temp'); await fs.promises.mkdir(tempDir, { recursive: true })
  const file = path.join(tempDir, `play2_${Date.now()}.mp3`)
  await run(`yt-dlp -f "ba/b" --extract-audio --audio-format mp3 --audio-quality 0 --no-playlist -o "${file}" "${video.url}"`)
  if(fs.existsSync(file)){ const buf=await fs.promises.readFile(file); await fs.promises.unlink(file).catch(()=>{}); await sock.sendMessage(m.chat,{audio:buf,mimetype:"audio/mpeg",fileName:video.title+".mp3"},{quoted:m}); return }
}
if(!dl) return m.reply("ғᴀɪʟᴇᴅ")
await sock.sendMessage(m.chat,{audio:{url:dl},mimetype:"audio/mpeg",fileName:video.title+".mp3"},{quoted:m})
}catch(e){ m.reply(e.message) }
}
}
