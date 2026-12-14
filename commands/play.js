'use strict'
import axios from 'axios'
import { exec } from 'child_process'
import fs from 'fs'
import path from 'path'
const run = (cmd) => new Promise((res) => exec(cmd, { maxBuffer: 1024*1024*500, timeout: 120000 }, (e, stdout, stderr) => res({ ok: !e, out: stdout, err: stderr || '' })))

async function ytSearch(query){
  const sr = await run(`yt-dlp --flat-playlist -J "ytsearch1:${query.replace(/"/g,'')}"`)
  try{
    const j = JSON.parse(sr.out); const e = (j.entries||[])[0]; if(!e) return null
    return { title:e.title, url:e.url||e.webpage_url, author:{name:e.uploader||'ᴜɴᴋɴᴏᴡɴ'}, timestamp:e.duration?`${Math.floor(e.duration/60)}:${String(Math.floor(e.duration%60)).padStart(2,'0')}`:'ᴜɴᴋɴᴏᴡɴ', views:e.view_count||0, thumbnail:e.thumbnails?.[e.thumbnails.length-1]?.url }
  }catch{ return null }
}
export default {
  name: "play", alias: ["music"],
  execute: async (sock, m, args, ctx) => {
    const chatId = m.chat || m.key?.remoteJid
    const quotedMsg = m.key ? m : undefined
    const prefix = ctx?.prefix || '.'
    const reply = async (text) => {
      try { if (typeof m.reply === 'function') return await m.reply(text)
        return await sock.sendMessage(chatId, { text }, { quoted: quotedMsg })
      } catch { return await sock.sendMessage(chatId, { text }, { quoted: quotedMsg }) }
    }
    let query = args?.join(" ") || ctx?.args?.join(" ") || ""
    if (!query) return await reply(`ᴜsᴀɢᴇ: ${prefix}ᴘʟᴀʏ ғᴀᴅᴇᴅ`)
    try { await sock.sendMessage(chatId, { react: { text: "🎵", key: m.key } }) } catch {}
    try {
      let video = await ytSearch(query)
      if (!video) return await reply("ɴᴏ ʀᴇsᴜʟᴛs")

      // SAME STRUCTURE AS SONG, DIFFERENT BOX LOOK
      let cap = `*╔═══ sᴛᴏʀᴍ ᴄʏʙᴇʀ ᴍᴅ 」═══❒*\n*║╭───────────────◆*\n*║│ ❍ ᴘʟᴀʏ ᴍᴜsɪᴄ*\n*║╰───────────────◆*\n*╚════════════════❒*\n*╔══════════════════❒*\n*┣◆ ᴛɪᴛʟᴇ:* ${video.title}\n*┣◆ ᴀʀᴛɪsᴛ:* ${video.author?.name || 'ᴜɴᴋɴᴏᴡɴ'}\n*┣◆ ᴄʜᴀɴɴᴇʟ:* ${video.author?.name || 'ᴜɴᴋɴᴏᴡɴ'}\n*┣◆ ᴅᴜʀᴀᴛɪᴏɴ:* ${video.timestamp || 'ᴜɴᴋɴᴏᴡɴ'}\n*┣◆ ᴠɪᴇᴡs:* ${(video.views || 0).toLocaleString()}\n*┣◆ ʙᴏᴛ ɴᴀᴍᴇ:* sᴛᴏʀᴍ ᴄʏʙᴇʀ ᴍᴅ\n*┣◆ ᴅᴀᴛᴇ:* ${new Date().toLocaleDateString()}\n*╚══════════════════❒*\n> *◇ ᴘᴏᴡᴇʀᴇᴅ ʙʏ sᴛᴏʀᴍ x*`

      try {
        if (video.thumbnail) {
          const res = await fetch(video.thumbnail)
          if (res.ok) { const thumbBuf = Buffer.from(await res.arrayBuffer()); await sock.sendMessage(chatId, { image: thumbBuf, caption: cap }, { quoted: quotedMsg }) }
          else await sock.sendMessage(chatId, { text: cap }, { quoted: quotedMsg })
        } else await sock.sendMessage(chatId, { text: cap }, { quoted: quotedMsg })
      } catch { await sock.sendMessage(chatId, { text: cap }, { quoted: quotedMsg }) }

      let dlUrl = null
      try { let r1 = await axios.get(`https://api.davidcyriltech.my.id/download/ytmp3?url=${encodeURIComponent(video.url)}`, { timeout: 15000 }); dlUrl = r1.data?.result?.downloadUrl || r1.data?.download_url || r1.data?.result?.download_url || r1.data?.url } catch {}
      if (!dlUrl) { try { let r2 = await axios.get(`https://api.ryzendesu.vip/api/downloader/ytmp3?url=${encodeURIComponent(video.url)}`, { timeout: 15000 }); dlUrl = r2.data?.url || r2.data?.downloadUrl || r2.data?.result?.url || r2.data?.result?.downloadUrl } catch {} }
      if (!dlUrl) { try { let r3 = await axios.get(`https://api.dreaded.site/api/ytdl/audio?url=${encodeURIComponent(video.url)}`, { timeout: 15000 }); dlUrl = r3.data?.result?.download || r3.data?.download || r3.data?.result?.url || r3.data?.url } catch {} }
      if (!dlUrl) {
        try {
          const tempDir = path.join(process.cwd(), 'temp'); await fs.promises.mkdir(tempDir, { recursive: true })
          const file = path.join(tempDir, `play_${Date.now()}.mp3`)
          const dr = await run(`yt-dlp -f "ba/b" --extract-audio --audio-format mp3 --audio-quality 0 --no-playlist -o "${file}" "${video.url}"`)
          if (fs.existsSync(file)) dlUrl = await fs.promises.readFile(file).then(b=>{fs.promises.unlink(file).catch(()=>{}); return b})
        } catch {}
      }
      if (!dlUrl) { try { let r5 = await axios.get(`https://api.zenkey.my.id/api/download/ytmp3?apikey=zenkey&url=${encodeURIComponent(video.url)}`, { timeout: 15000 }); dlUrl = r5.data?.result?.download?.url || r5.data?.result?.url } catch {} }
      if (!dlUrl) return await reply("ғᴀɪʟᴇᴅ ᴛᴏ ɢᴇᴛ ᴀᴜᴅɪᴏ ʟɪɴᴋ, ᴛʀʏ ᴀɢᴀɪɴ")
      const safeTitle = (video.title || 'sᴛᴏʀᴍ-ᴄʏʙᴇʀ-ᴍᴅ').replace(/[\\/:*?"<>|]/g, '').slice(0, 60)
      try {
        await sock.sendMessage(chatId, { audio: Buffer.isBuffer(dlUrl) ? dlUrl : { url: dlUrl }, mimetype: "audio/mpeg", fileName: safeTitle + ".mp3", ptt: false }, { quoted: quotedMsg })
      } catch {
        const res = await fetch(dlUrl); const buf = Buffer.from(await res.arrayBuffer())
        await sock.sendMessage(chatId, { audio: buf, mimetype: "audio/mpeg", fileName: safeTitle + ".mp3", ptt: false }, { quoted: quotedMsg })
      }
      console.log('ᴘʟᴀʏ ᴅᴏɴᴇ')
    } catch (e) { console.log(e); await reply("ᴇʀʀᴏʀ: " + e.message) }
  }
}
