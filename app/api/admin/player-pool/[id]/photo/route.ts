/**
 * POST   /api/admin/player-pool/[id]/photo — upload a player photo (multipart field "file")
 * DELETE /api/admin/player-pool/[id]/photo — remove the photo link
 *
 * Superadmin only. Files go to the public Supabase Storage bucket "player-photos".
 */
import { NextResponse } from "next/server";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { requireSuperAdmin } from "@/lib/server/auth";
import { setCatalogPhoto } from "@/lib/server/player-pool";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const BUCKET = "player-photos";
const MAX_BYTES = 2 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

async function ensureBucket() {
  const storage = getSupabaseAdminClient().storage;
  const { data } = await storage.getBucket(BUCKET);
  if (data) return;
  const { error } = await storage.createBucket(BUCKET, {
    public: true,
    fileSizeLimit: MAX_BYTES,
    allowedMimeTypes: Object.keys(TYPES),
  });
  if (error && !/already exists/i.test(error.message)) {
    throw new AppError(error.message, 500, "PHOTO_BUCKET_FAILED");
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireSuperAdmin();
    const { id } = await context.params;
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new AppError("Choose a photo first.", 400, "NO_FILE");
    const ext = TYPES[file.type];
    if (!ext) throw new AppError("Use a JPG, PNG or WebP photo.", 400, "BAD_PHOTO_TYPE");
    if (file.size > MAX_BYTES) throw new AppError("The photo must be 2 MB or smaller.", 400, "PHOTO_TOO_LARGE");

    await ensureBucket();
    const path = `${id}/${Date.now()}.${ext}`;
    const storage = getSupabaseAdminClient().storage.from(BUCKET);
    const { error } = await storage.upload(path, file, { contentType: file.type, upsert: true });
    if (error) throw new AppError(error.message, 500, "PHOTO_UPLOAD_FAILED");

    const player = await setCatalogPhoto(id, storage.getPublicUrl(path).data.publicUrl);
    return NextResponse.json({ ok: true, player });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireSuperAdmin();
    const { id } = await context.params;
    const player = await setCatalogPhoto(id, null);
    return NextResponse.json({ ok: true, player });
  } catch (error) {
    return handleRouteError(error);
  }
}
