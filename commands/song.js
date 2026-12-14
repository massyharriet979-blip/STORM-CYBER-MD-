import { exec } from 'child_process'
import fs from 'fs'
import path from 'path'

const run = (cmd) => new Promise((res) => exec(cmd, { maxBuffer: 1024*1024*500, timeout: 120000 }, (e, stdout, stderr) => res({ ok: !e, out: stdout, err: stderr || '' })))

function toSC(s){
  const mp={a:'ᴀ',b:'ʙ',c:'ᴄ',d:'ᴅ',e:'ᴇ',f:'ғ',g:'ɢ',h:'ʜ',i:'ɪ',j:'ᴊ',k:'ᴋ',l:'ʟ',m:'ᴍ',n:'ɴ',o:'ᴏ',p:'ᴘ',q:'ǫ',r:'ʀ',s:'ꜱ',t:'ᴛ',u:'ᴜ',v:'ᴠ',w:'ᴡ',x:'x',y:'ʏ',z:'ᴢ'}
  return String(s).toLowerCase().split('').map(c=>mp[c]||c).join('')
}

export default {
  name: 'song',
  async execute(sock, from, msg, args) {
    if (!args?.length) {
      return sock.sendMessage(from, { text: `> ${toSC('Usage: .song song name')}` }, { quoted: msg })
    }
    try {
      try { await sock.sendMessage(from, { react: { text: '🎧', key: msg.key } }) } catch {}
      const query = args.join(' ').replace(/"/g, '')

      // search - retry once if refused
      let sr = await run(`yt-dlp --flat-playlist -J "ytsearch1:${query}"`)
      if (!sr.ok) sr = await run(`yt-dlp --flat-playlist -J --force-ipv4 "ytsearch1:${query}"`)
      let v = null
      try {
        const j = JSON.parse(sr.out)
        const e = (j.entries || [])[0]
        if (e) v = { title: e.title, url: e.url || e.webpage_url, author: e.uploader || 'Unknown', duration: e.duration, thumbnail: e.thumbnails?.[e.thumbnails.length-1]?.url }
      } catch {}
      if (!v) return sock.sendMessage(from, { text: toSC('No search results found.') }, { quoted: msg })

      const mins = v.duration ? `${Math.floor(v.duration/60)}:${String(Math.floor(v.duration%60)).padStart(2,'0')}` : 'Unknown'
      const cap = `*╔═══ ${toSC('storm cyber md')} 」═══❒*\n*║╭───────────────◆*\n*║│ ❍ ${toSC('audio downloader')}*\n*║╰───────────────◆*\n*╚════════════════❒*\n*╔══════════════════❒*\n*┣◆ ${toSC('title')}:* ${v.title}\n*┣◆ ${toSC('duration')}:* ${mins}\n*┣◆ ${toSC('author')}:* ${v.author}\n*╚══════════════════❒*\n> *◇ ${toSC('powered by storm x')}*`

      if (v.thumbnail) {
        try { await sock.sendMessage(from, { image: { url: v.thumbnail }, caption: cap }, { quoted: msg }) } catch {}
      }

      const tempDir = path.join(process.cwd(), 'temp')
      await fs.promises.mkdir(tempDir, { recursive: true })
      const file = path.join(tempDir, `song_${Date.now()}.mp3`)
      // try best audio first, then fallback if YouTube refuses
      let dr = await run(`yt-dlp -f "ba/b" --extract-audio --audio-format mp3 --audio-quality 0 --no-playlist --force-ipv4 -o "${file}" "${v.url}"`)
      if (!fs.existsSync(file)) {
        dr = await run(`yt-dlp -f "bestaudio/best" --extract-audio --audio-format mp3 --audio-quality 0 --no-playlist --no-check-certificates -o "${file}" "${v.url}"`)
      }
      if (!fs.existsSync(file)) throw new Error('yt-dlp download failed: ' + dr.err.slice(0,300))

      const audio = await fs.promises.readFile(file)
      await sock.sendMessage(from, { audio, mimetype: 'audio/mpeg', fileName: 'STORM-CYBER-MD.mp3' }, { quoted: msg })
      await fs.promises.unlink(file).catch(()=>{})
    } catch (error) {
      console.error('[SONG ERROR]', error.message)
      try { await sock.sendMessage(from, { text: toSC('Song processing failed. Try again.') }, { quoted: msg }) } catch {}
    }
  }
}
