const fs = require('fs');
const scr = require('./backend/src/services/screensaver');
const buf = fs.readFileSync('Amdocs2026.scr');
const video = scr.extractVideo(buf);
if (video.length < 100000) {
  console.error('extract too small', video.length);
  process.exit(1);
}
const header = Buffer.from('Content-Disposition: form-data; name="file"; filename="Amdocs2026.scr"\r\n\r\n', 'latin1');
const body = Buffer.concat([
  Buffer.from('--bound\r\n', 'latin1'),
  header,
  buf,
  Buffer.from('\r\n--bound--\r\n', 'latin1'),
]);
const parsed = scr.fileFromMultipart(body, 'multipart/form-data; boundary=bound');
if (parsed.filename !== 'Amdocs2026.scr' || parsed.data.length !== buf.length) {
  console.error('multipart mismatch', parsed.filename, parsed.data.length, buf.length);
  process.exit(1);
}
process.env.FFMPEG_PATH = process.env.TEMP + '\\ffmpeg-bin\\node_modules\\ffmpeg-static\\ffmpeg.exe';
scr.convertToMp4(video).then((mp4) => {
  const mark = mp4.slice(4, 8).toString('latin1');
  if (mark !== 'ftyp') {
    console.error('not mp4', mark);
    process.exit(1);
  }
  console.log('ok', video.length, mp4.length);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
