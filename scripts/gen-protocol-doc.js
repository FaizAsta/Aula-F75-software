'use strict';

/*
 * Writes docs/PROTOCOL.md ("what every code means") from src/js/codes.js.
 *
 *   node scripts/gen-protocol-doc.js            write the file
 *   node scripts/gen-protocol-doc.js --check    exit 1 when the file on disk is out of date (npm test does the same)
 *
 * The document is generated so it can never drift from the code book: to change a sentence, edit src/js/codes.js and run this.
 */

const fs = require('node:fs');
const path = require('node:path');
const C = require('../src/js/codes.js');

const file = path.join(__dirname, '..', 'docs', 'PROTOCOL.md');
const text = C.toMarkdown();

if (process.argv.includes('--check')) {
  const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (have !== text) {
    console.error('docs/PROTOCOL.md is out of date: run  node scripts/gen-protocol-doc.js');
    process.exit(1);
  }
  console.log('docs/PROTOCOL.md is up to date');
} else {
  fs.writeFileSync(file, text);
  console.log(`wrote ${path.relative(process.cwd(), file)} (${text.length} bytes)`);
}
