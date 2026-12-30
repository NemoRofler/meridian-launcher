/* Копирует установщик dist/Meridian-Launcher-win.exe в корень проекта,
   чтобы готовый установщик лежал рядом с исходниками. */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const name = 'Meridian-Launcher-win.exe';
const src = path.join(root, 'dist', name);
const dest = path.join(root, name);

fs.copyFileSync(src, dest);
console.log(`copied dist/${name} -> ${name}`);
