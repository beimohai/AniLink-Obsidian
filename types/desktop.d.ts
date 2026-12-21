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

/** The Electron APIs already supplied by desktop Obsidian. */
declare namespace AniLinkDesktop {
  interface Cookie { name: string; value: string; domain?: string; path?: string }
  interface Session {
    fetch(input: string, init?: RequestInit): Promise<Response>;
    cookies: {
      get(filter: { url?: string; domain?: string }): Promise<Cookie[]>;
      remove(url: string, name: string): Promise<void>;
      flushStore(): Promise<void>;
    };
  }
  interface Electron {
    shell: {
      openExternal(url: string): Promise<void>;
      openPath(path: string): Promise<string>;
    };
    remote: {
      clipboard: { readText(): string };
      dialog: { showOpenDialog(options: { properties: string[]; filters?: { name: string; extensions: string[] }[] }): Promise<{ canceled: boolean; filePaths: string[] }> };
      session: { defaultSession: Session; fromPartition(partition: string): Session };
      getCurrentWebContents(): { getUserAgent(): string };
    };
  }
}
