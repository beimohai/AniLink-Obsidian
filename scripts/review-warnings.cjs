/*
 * AniLink-Obsidian
 * Copyright (C) 2026 北漠海 (beimohai)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

"use strict";
const fs = require('node:fs');
const { ESLint } = require('eslint');

(async () => {
  const eslint = new ESLint({ overrideConfigFile: 'eslint.review.config.mjs' });
  const results = await eslint.lintFiles(['main.js', 'core.js']);
  const counts = {};
  let errors = 0;
  for (const result of results) {
    errors += result.errorCount;
    for (const message of result.messages)
      counts[message.ruleId || 'parser'] = (counts[message.ruleId || 'parser'] || 0) + 1;
  }
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync('test-results/warnings-review.json', JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify({
    errors,
    rules: counts,
    cssImportant: (fs.readFileSync('styles.css', 'utf8').match(/!important/g) || []).length,
    report: 'test-results/warnings-review.json',
  }, null, 2));
  if (errors) process.exitCode = 1;
})().catch((error) => { console.error(error); process.exitCode = 1; });
