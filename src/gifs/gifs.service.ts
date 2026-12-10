import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { env } from '../config/env.js';
import { isAllowedGifUrl } from './gif-hosts.js';

export const GifItem = z
  .object({
    id: z.string(),
    url: z.string(),
    previewUrl: z.string(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
  })
  .meta({ id: 'GifItem' });
export type GifItem = z.infer<typeof GifItem>;

export const GifSearchResponse = z
  .object({
    /** false when no provider key is configured — the app hides the GIF button. */
    enabled: z.boolean(),
    provider: z.string(),
    /** "Powered by …" attribution the provider requires. */
    attribution: z.string(),
    items: z.array(GifItem),
  })
  .meta({ id: 'GifSearchResponse' });
export type GifSearchResponse = z.infer<typeof GifSearchResponse>;

export const GifSearchQuery = z.object({
  q: z.string().trim().max(50).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
export type GifSearchQuery = z.infer<typeof GifSearchQuery>;

type Json = Record<string, unknown>;
const num = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
const str = (...vs: unknown[]) => (vs.find((v) => typeof v === 'string' && v) as string | undefined) ?? '';
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

/**
 * GIF search proxy (PLAN §9.4): the provider key never leaves the server.
 * GIF_PROVIDER = klipy | giphy | tenor, GIF_API_KEY = the provider key.
 */
@Injectable()
export class GifsService {
  private readonly logger = new Logger(GifsService.name);

  async search(query: GifSearchQuery, locale: string): Promise<GifSearchResponse> {
    const provider = env().GIF_PROVIDER;
    const key = env().GIF_API_KEY;
    const attribution = { klipy: 'Powered by KLIPY', giphy: 'Powered by GIPHY', tenor: 'Powered by Tenor' }[provider];
    if (!key) return { enabled: false, provider, attribution, items: [] };

    const q = query.q?.trim() ?? '';
    const limit = query.limit ?? 24;
    try {
      const items = await this.fetchProvider(provider, key, q, limit, locale);
      return { enabled: true, provider, attribution, items: items.filter((i) => isAllowedGifUrl(i.url) && isAllowedGifUrl(i.previewUrl)) };
    } catch (err) {
      this.logger.warn(`GIF search failed (${provider}): ${(err as Error).message}`);
      return { enabled: true, provider, attribution, items: [] };
    }
  }

  private async fetchProvider(provider: string, key: string, q: string, limit: number, locale: string): Promise<GifItem[]> {
    const get = async (url: string) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return obj(await res.json());
    };
    const e = encodeURIComponent;

    if (provider === 'giphy') {
      const path = q ? `search?q=${e(q)}&` : 'trending?';
      const body = await get(`https://api.giphy.com/v1/gifs/${path}api_key=${e(key)}&limit=${limit}&rating=pg-13&lang=${e(locale)}`);
      return (Array.isArray(body.data) ? body.data : []).map((g: Json) => {
        const images = obj(g.images);
        const full = obj(images.fixed_height);
        const small = obj(images.fixed_height_small);
        return { id: String(g.id), url: str(full.url), previewUrl: str(small.url, full.url), width: num(full.width), height: num(full.height) };
      });
    }

    if (provider === 'tenor') {
      const path = q ? `search?q=${e(q)}&` : 'featured?';
      const body = await get(`https://tenor.googleapis.com/v2/${path}key=${e(key)}&limit=${limit}&contentfilter=medium&media_filter=gif,tinygif&locale=${e(locale)}`);
      return (Array.isArray(body.results) ? body.results : []).map((g: Json) => {
        const media = obj(g.media_formats);
        const full = obj(media.gif);
        const small = obj(media.tinygif);
        const dims = Array.isArray(full.dims) ? full.dims : [];
        return { id: String(g.id), url: str(full.url), previewUrl: str(small.url, full.url), width: num(dims[0]), height: num(dims[1]) };
      });
    }

    // klipy (default)
    const path = q ? `search?q=${e(q)}&` : 'trending?';
    const body = await get(`https://api.klipy.com/api/v1/${e(key)}/gifs/${path}per_page=${limit}&locale=${e(locale)}&content_filter=medium`);
    const data = obj(body.data);
    const list = Array.isArray(data.data) ? data.data : [];
    return list.map((g: Json) => {
      const file = obj(g.file);
      const md = obj(obj(file.md).gif);
      const sm = obj(obj(file.sm).gif);
      return { id: typeof g.id === 'number' ? String(g.id) : str(g.id, g.slug), url: str(md.url), previewUrl: str(sm.url, md.url), width: num(md.width), height: num(md.height) };
    });
  }
}
