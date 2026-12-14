import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
const run = promisify(exec);
const YT = `yt-dlp --remote-components ejs:github --js-runtimes node --no-warnings`;

export default{
name:"video",
aliases:["ytvideo","ytmp4"],
execute: async(sock,m,args)=>{
  let query = args.join(" ").trim();
  if(!query) return m.reply("Usage: .video alan walker faded");
  await sock.sendMessage(m.chat,{react:{text:"🎥",key:m.key}}).catch(()=>{});
  let tmpFile = path.join(process.cwd(), `tmp_${Date.now()}.mp4`);
  try{
    let videoUrl = query;
    let title = query;
    if(!query.includes("http")){
      let { stdout } = await run(`${YT} --no-playlist --print id --default-search ytsearch1 "${query.replace(/"/g,'')}"`, { timeout: 40000, maxBuffer: 1024*1024*10 });
      let id = stdout.trim().split("\n")[0];
      if(!id) return m.reply("Not found. Try a direct YouTube link.");
      videoUrl = `https://www.youtube.com/watch?v=${id}`;
    }
    try{
      let { stdout: t } = await run(`${YT} --no-playlist --print title "${videoUrl}"`, { timeout: 40000 });
      if(t.trim()) title = t.trim();
    }catch{}
    title = title.replace(/[^a-zA-Z0-9 _-]/g,'').slice(0,50) || "video";
    await run(`${YT} -f "bv*[height<=720]+ba/best" --merge-output-format mp4 --no-playlist -o "${tmpFile}" "${videoUrl}"`, { timeout: 180000, maxBuffer: 1024*1024*10 });
    if(!fs.existsSync(tmpFile)) return m.reply("Download failed. Try again.");
    await sock.sendMessage(m.chat,{video: fs.readFileSync(tmpFile), mimetype:"video/mp4", fileName: title+".mp4"},{quoted:m});
  }catch(e){
    console.log("[VIDEO] FULL ERROR:", e.message);
    m.reply("Error: " + e.message.slice(0,200));
  } finally {
    try{ if(fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); }catch{}
  }
}
}
