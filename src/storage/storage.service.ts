import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { badRequest } from '../common/errors.js';

const AVATAR_SIZE = 512;
const PACK_ICON_SIZE = 512;
/** Longest side of a photo challenge picture. */
const PHOTO_MAX_SIDE = 1600;
/** Formats accepted for photo challenge uploads (no SVG / PDF / TIFF). */
const PHOTO_FORMATS: ReadonlySet<string> = new Set(['jpeg', 'png', 'webp', 'heif', 'gif']);

/** Object storage: MinIO locally, Cloudflare R2 / S3 in production (PLAN §9.1). */
@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client | null;

  constructor() {
    const e = env();
    this.client =
      e.S3_ENDPOINT && e.S3_ACCESS_KEY && e.S3_SECRET_KEY
        ? new S3Client({
            endpoint: e.S3_ENDPOINT,
            region: e.S3_REGION,
            forcePathStyle: true,
            credentials: { accessKeyId: e.S3_ACCESS_KEY, secretAccessKey: e.S3_SECRET_KEY },
          })
        : null;
  }

  get enabled(): boolean {
    return this.client !== null && !!env().S3_PUBLIC_URL;
  }

  /** Locally: create the MinIO bucket with public-read on first start. In production the bucket is provisioned. */
  async onModuleInit(): Promise<void> {
    if (!this.client || env().NODE_ENV === 'production') return;
    const Bucket = env().S3_BUCKET;
    try {
      await this.client.send(new HeadBucketCommand({ Bucket }));
    } catch {
      try {
        await this.client.send(new CreateBucketCommand({ Bucket }));
        await this.client.send(
          new PutBucketPolicyCommand({
            Bucket,
            Policy: JSON.stringify({
              Version: '2012-10-17',
              Statement: [
                {
                  Effect: 'Allow',
                  Principal: { AWS: ['*'] },
                  Action: ['s3:GetObject'],
                  Resource: [`arn:aws:s3:::${Bucket}/*`],
                },
              ],
            }),
          }),
        );
        this.logger.log(`Created bucket ${Bucket}`);
      } catch (err) {
        this.logger.warn(`Object storage unavailable: ${(err as Error).message}`);
      }
    }
  }

  /** Square-crops, resizes to 512px webp and uploads. Returns the public URL. */
  async uploadAvatar(userId: string, input: Buffer): Promise<string> {
    if (!this.client || !this.enabled) throw badRequest('STORAGE_DISABLED', 'Object storage is not configured');
    let image: Buffer;
    try {
      image = await sharp(input, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover' })
        .webp({ quality: 82 })
        .toBuffer();
    } catch {
      throw badRequest('INVALID_FILE', 'Not a supported image');
    }
    const key = `avatars/${userId}/${randomUUID()}.webp`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: env().S3_BUCKET,
        Key: key,
        Body: image,
        ContentType: 'image/webp',
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    return `${env().S3_PUBLIC_URL!.replace(/\/$/, '')}/${key}`;
  }

  /**
   * Pack icon from the dashboard: fitted into a 512px transparent square (keeps the whole image), webp.
   * Returns the public URL.
   */
  async uploadPackIcon(packId: string, input: Buffer): Promise<string> {
    if (!this.client || !this.enabled) throw badRequest('STORAGE_DISABLED', 'Object storage is not configured');
    let image: Buffer;
    try {
      image = await sharp(input, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(PACK_ICON_SIZE, PACK_ICON_SIZE, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .webp({ quality: 90 })
        .toBuffer();
    } catch {
      throw badRequest('INVALID_FILE', 'Not a supported image');
    }
    const key = `packs/${packId}/${randomUUID()}.webp`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: env().S3_BUCKET,
        Key: key,
        Body: image,
        ContentType: 'image/webp',
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    return `${env().S3_PUBLIC_URL!.replace(/\/$/, '')}/${key}`;
  }

  /**
   * Photo challenge picture (PLAN §3.13): EXIF orientation applied, fitted inside 1600px (never enlarged), all
   * metadata (EXIF / GPS) dropped, webp. Only real photo formats are accepted. Returns the public URL and final size.
   */
  async uploadChallengePhoto(
    groupId: string,
    challengeId: string,
    input: Buffer,
  ): Promise<{ url: string; width: number; height: number }> {
    if (!this.client || !this.enabled) throw badRequest('STORAGE_DISABLED', 'Object storage is not configured');
    let image: { data: Buffer; info: { width: number; height: number } };
    try {
      // Phone cameras go well past 40 MP; the upload itself is capped at 10 MB by the controller.
      const source = sharp(input, { limitInputPixels: 120_000_000 });
      const { format } = await source.metadata();
      if (!format || !PHOTO_FORMATS.has(format)) throw new Error(`unsupported format ${format}`);
      // sharp writes no input metadata unless asked to (withMetadata), so EXIF / GPS never reach the stored file.
      image = await source
        .rotate()
        .resize(PHOTO_MAX_SIDE, PHOTO_MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer({ resolveWithObject: true });
    } catch {
      throw badRequest('INVALID_FILE', 'Not a supported image');
    }
    const key = `photos/${groupId}/${challengeId}/${randomUUID()}.webp`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: env().S3_BUCKET,
        Key: key,
        Body: image.data,
        ContentType: 'image/webp',
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    return { url: `${env().S3_PUBLIC_URL!.replace(/\/$/, '')}/${key}`, width: image.info.width, height: image.info.height };
  }

  /** Best-effort delete of an object we previously uploaded. */
  async deleteByUrl(url: string | null): Promise<void> {
    await this.removeByUrl(url);
  }

  /**
   * Like `deleteByUrl`, but tells whether the object is gone: false only when the delete request failed (the caller
   * can keep its row and retry later). A URL that isn't ours, or no storage at all, counts as gone.
   */
  async removeByUrl(url: string | null): Promise<boolean> {
    const base = env().S3_PUBLIC_URL?.replace(/\/$/, '');
    if (!this.client || !url || !base || !url.startsWith(`${base}/`)) return true;
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: env().S3_BUCKET, Key: url.slice(base.length + 1) }));
      return true;
    } catch (err) {
      this.logger.warn(`Delete failed for ${url}: ${(err as Error).message}`);
      return false;
    }
  }
}
