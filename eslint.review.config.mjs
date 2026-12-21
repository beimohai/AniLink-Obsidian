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

import base from './eslint.config.mjs';
import obsidianmd from 'eslint-plugin-obsidianmd';

const typescriptRules = obsidianmd.configs.recommended.find(
  (config) => config.plugins?.['@typescript-eslint'],
).plugins['@typescript-eslint'];

// Keep review warnings visible independently of the release's error checks.
export default [...base, {
  files: ['main.js', 'core.js'],
  plugins: { '@typescript-eslint': typescriptRules },
  rules: {
    '@typescript-eslint/no-unsafe-assignment': 'warn',
    '@typescript-eslint/no-unsafe-call': 'warn',
    '@typescript-eslint/no-unsafe-return': 'warn',
    '@typescript-eslint/no-unsafe-argument': 'warn',
    '@typescript-eslint/no-unsafe-member-access': 'warn',
    '@typescript-eslint/no-require-imports': 'warn',
    'obsidianmd/no-nodejs-modules': 'warn',
    'obsidianmd/settings-tab/prefer-setting-definitions': 'warn',
  },
}];
