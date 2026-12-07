const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const CUSTOM_FILE = path.join(DATA_DIR, 'tour-screensaver.mp4');
const DEFAULT_FILE = path.join(__dirname, '..', '..', '..', 'frontend', 'dist', 'amdocs2026.mp4');
const MAX_BYTES = 40 * 1024 * 1024;
const ASF = Buffer.from([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c]);

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function defaultScreensaver() {
  return { name: 'Amdocs2026.scr', custom: false, updatedAt: 0 };
}

function cleanScreensaver(input) {
  const src = input && typeof input === 'object' ? input : {};
  let name = String(src.name || '').replace(/[\\/]/g, '').replace(/\u0000/g, '').trim().slice(0, 120);
  if (!/^[A-Za-z0-9._ ()-]+\.scr$/i.test(name)) name = 'Amdocs2026.scr';
  const updatedAt = Number(src.updatedAt);
  return {
    name,
    custom: src.custom === true,
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0,
  };
}

function ffmpegBin() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;
  const bundled = path.join(__dirname, '..', '..', 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (fs.existsSync(bundled)) return bundled;
  return 'ffmpeg';
}

function fileFromMultipart(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(contentType || ''));
  if (!match) throw httpError(400, 'Choose an .scr screensaver file.');
  const boundary = Buffer.from(`--${(match[1] || match[2]).trim()}`);
  const start = body.indexOf(boundary);
  if (start < 0) throw httpError(400, 'Choose an .scr screensaver file.');
  const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), start);
  if (headerEnd < 0) throw httpError(400, 'Choose an .scr screensaver file.');
  const header = body.slice(start, headerEnd).toString('latin1');
  const nameMatch = /filename="([^"]*)"/i.exec(header) || /filename=([^;\r\n]+)/i.exec(header);
  const filename = String(nameMatch ? nameMatch[1] : '')
    .replace(/[\\/]/g, '')
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, 120);
  if (!/\.scr$/i.test(filename)) throw httpError(400, 'Choose an .scr screensaver file.');
  const dataStart = headerEnd + 4;
  const next = Buffer.concat([Buffer.from('\r\n'), boundary]);
  let dataEnd = body.indexOf(next, dataStart);
  if (dataEnd < 0) dataEnd = body.length;
  const data = body.slice(dataStart, dataEnd);
  if (!data.length) throw httpError(400, 'That screensaver file is empty.');
  return { filename, data };
}

function extractVideo(buf) {
  const at = buf.indexOf(ASF);
  if (at < 0) throw httpError(400, 'That screensaver has no video. Choose an .scr like Amdocs2026.scr.');
  const fp = at + 30;
  if (buf.length < fp + 48) throw httpError(400, 'Could not read the video inside that screensaver.');
  let fileSize = 0;
  try {
    fileSize = Number(buf.readBigUInt64LE(fp + 40));
  } catch (err) {
    throw httpError(400, 'Could not read the video inside that screensaver.');
  }
  if (!Number.isFinite(fileSize) || fileSize < 1000 || at + fileSize > buf.length) {
    throw httpError(400, 'Could not read the video inside that screensaver.');
  }
  return buf.slice(at, at + fileSize);
}

function convertToMp4(wmv) {
  const bin = ffmpegBin();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'udp-scr-'));
  const input = path.join(dir, 'in.wmv');
  const output = path.join(dir, 'out.mp4');
  fs.writeFileSync(input, wmv);
  return new Promise((resolve, reject) => {
    const child = spawn(
      bin,
      ['-y', '-i', input, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '16', '-preset', 'slow', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', output],
      { windowsHide: true }
    );
    let logged = '';
    child.stderr.on('data', (chunk) => {
      logged = (logged + chunk.toString()).slice(-2000);
    });
    child.on('error', (err) => {
      fs.rmSync(dir, { recursive: true, force: true });
      if (err.code === 'ENOENT') {
        reject(httpError(500, 'The server cannot prepare screensaver videos yet.'));
        return;
      }
      reject(httpError(500, 'Could not prepare that screensaver.'));
    });
    child.on('close', (code) => {
      if (code !== 0 || !fs.existsSync(output)) {
        console.error('[udp-sanity] screensaver convert failed', code, logged.slice(-400));
        fs.rmSync(dir, { recursive: true, force: true });
        reject(httpError(400, 'Could not prepare that screensaver video.'));
        return;
      }
      const mp4 = fs.readFileSync(output);
      fs.rmSync(dir, { recursive: true, force: true });
      resolve(mp4);
    });
  });
}

function mediaPath() {
  if (fs.existsSync(CUSTOM_FILE)) return CUSTOM_FILE;
  if (fs.existsSync(DEFAULT_FILE)) return DEFAULT_FILE;
  return '';
}

function saveCustom(mp4) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const temp = `${CUSTOM_FILE}.tmp`;
  fs.writeFileSync(temp, mp4);
  fs.renameSync(temp, CUSTOM_FILE);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BYTES) throw httpError(413, 'That screensaver file is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

module.exports = {
  MAX_BYTES,
  defaultScreensaver,
  cleanScreensaver,
  fileFromMultipart,
  extractVideo,
  convertToMp4,
  mediaPath,
  saveCustom,
  readBody,
};
