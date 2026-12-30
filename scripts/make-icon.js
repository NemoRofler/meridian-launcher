/* Генерация иконок build/icon.png и build/icon.ico из assets/logo.svg.
   Запуск: node_modules\electron\dist\electron.exe scripts\make-icon.js */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BUILD = path.join(ROOT, 'build');
const SIZE = 256;

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  fs.mkdirSync(BUILD, { recursive: true });
  const logoUrl = 'file:///' + path.join(ROOT, 'src', 'renderer', 'assets', 'logo.svg').replace(/\\/g, '/');
  const tmpHtml = path.join(BUILD, '_icon.html');
  fs.writeFileSync(
    tmpHtml,
    `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden"><img src="${logoUrl}" width="${SIZE}" height="${SIZE}" style="display:block"></body></html>`,
    'utf8'
  );

  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true }
  });
  await win.loadFile(tmpHtml);
  await new Promise((r) => setTimeout(r, 600));

  const img = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE });
  const png = img.toPNG();
  const bitmap = img.toBitmap();
  const cornerAlpha = bitmap[3];
  const centerAlpha = bitmap[(SIZE / 2 * SIZE + SIZE / 2) * 4 + 3];
  console.log(`icon: ${img.getSize().width}x${img.getSize().height}, corner alpha=${cornerAlpha}, center alpha=${centerAlpha}`);

  fs.writeFileSync(path.join(BUILD, 'icon.png'), png);
  fs.writeFileSync(path.join(BUILD, 'icon-256.png'), png);

  // ICO-контейнер с одним PNG-изображением 256x256 (поддерживается Windows Vista+).
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);        // reserved
  header.writeUInt16LE(1, 2);        // type: icon
  header.writeUInt16LE(1, 4);        // count
  header.writeUInt8(0, 6);           // width 256 -> 0
  header.writeUInt8(0, 7);           // height 256 -> 0
  header.writeUInt8(0, 8);           // palette
  header.writeUInt8(0, 9);           // reserved
  header.writeUInt16LE(1, 10);       // planes
  header.writeUInt16LE(32, 12);      // bpp
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  fs.writeFileSync(path.join(BUILD, 'icon.ico'), Buffer.concat([header, png]));

  fs.unlinkSync(tmpHtml);
  console.log('written build/icon.ico, build/icon.png');
  app.quit();
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
