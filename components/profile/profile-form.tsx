"use client";

import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { AuthSubmitButton } from "@/components/auth/auth-submit-button";

interface ProfileFormProps {
  defaultDisplayName: string;
  initialAvatarUrl: string | null;
  initials: string;
  avatarBg: string;
  action: (formData: FormData) => Promise<void>;
}

interface PendingCrop {
  objectUrl: string;
  img: HTMLImageElement;
  naturalWidth: number;
  naturalHeight: number;
}

const MAX_DATA_URL_CHARS = 140_000;
const AVATAR_PX = 192;
const CROP_VIEW_PX = 240;

function getClampedOffset(
  offsetX: number,
  offsetY: number,
  naturalW: number,
  naturalH: number,
  rotation: number,
  zoom: number,
) {
  const rotated = rotation % 180 !== 0;
  const effW = rotated ? naturalH : naturalW;
  const effH = rotated ? naturalW : naturalH;
  const baseScale = Math.max(CROP_VIEW_PX / effW, CROP_VIEW_PX / effH);
  const scale = baseScale * zoom;
  const drawnW = effW * scale;
  const drawnH = effH * scale;
  const maxX = Math.max(0, (drawnW - CROP_VIEW_PX) / 2);
  const maxY = Math.max(0, (drawnH - CROP_VIEW_PX) / 2);

  return {
    x: Math.max(-maxX, Math.min(maxX, offsetX)),
    y: Math.max(-maxY, Math.min(maxY, offsetY)),
    scale,
  };
}

function renderCroppedDataUrl(
  crop: PendingCrop,
  offsetX: number,
  offsetY: number,
  zoom: number,
  rotation: number,
): string {
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_PX;
  canvas.height = AVATAR_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas image processing is unavailable.");
  }

  const { x, y, scale } = getClampedOffset(
    offsetX,
    offsetY,
    crop.naturalWidth,
    crop.naturalHeight,
    rotation,
    zoom,
  );
  const outputRatio = AVATAR_PX / CROP_VIEW_PX;

  ctx.save();
  ctx.translate(AVATAR_PX / 2 + x * outputRatio, AVATAR_PX / 2 + y * outputRatio);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(scale * outputRatio, scale * outputRatio);
  ctx.drawImage(
    crop.img,
    -crop.naturalWidth / 2,
    -crop.naturalHeight / 2,
    crop.naturalWidth,
    crop.naturalHeight,
  );
  ctx.restore();

  let dataUrl = canvas.toDataURL("image/webp", 0.84);
  if (!dataUrl.startsWith("data:image/webp") || dataUrl.length > MAX_DATA_URL_CHARS) {
    dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  }
  if (dataUrl.length > MAX_DATA_URL_CHARS) {
    dataUrl = canvas.toDataURL("image/jpeg", 0.68);
  }
  if (dataUrl.length > MAX_DATA_URL_CHARS) {
    throw new Error("Image is too large even after cropping. Try a smaller photo.");
  }
  return dataUrl;
}

export function ProfileForm({
  defaultDisplayName,
  initialAvatarUrl,
  initials,
  avatarBg,
  action,
}: ProfileFormProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(
    null,
  );

  const [previewUrl, setPreviewUrl] = useState<string | null>(initialAvatarUrl);
  const [avatarAction, setAvatarAction] = useState<"keep" | "set" | "clear">("keep");
  const [avatarValue, setAvatarValue] = useState<string>(initialAvatarUrl ?? "");
  const [processing, setProcessing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  // Crop modal state
  const [pendingCrop, setPendingCrop] = useState<PendingCrop | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!viewerOpen && !pendingCrop) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (pendingCrop) {
          URL.revokeObjectURL(pendingCrop.objectUrl);
          setPendingCrop(null);
        } else {
          setViewerOpen(false);
        }
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [pendingCrop, viewerOpen]);

  useEffect(() => {
    return () => {
      if (pendingCrop) {
        URL.revokeObjectURL(pendingCrop.objectUrl);
      }
    };
  }, [pendingCrop]);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setLocalError("Please choose an image file (PNG, JPG, WebP, or GIF).");
      return;
    }

    setProcessing(true);
    setLocalError(null);
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new window.Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Could not read image file."));
        el.src = objectUrl;
      });

      const naturalWidth = img.naturalWidth || img.width;
      const naturalHeight = img.naturalHeight || img.height;
      if (!naturalWidth || !naturalHeight) {
        throw new Error("Invalid image dimensions.");
      }

      setZoom(1);
      setRotation(0);
      setOffset({ x: 0, y: 0 });
      setPendingCrop({ objectUrl, img, naturalWidth, naturalHeight });
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      setLocalError(
        error instanceof Error ? error.message : "Could not process selected photo.",
      );
    } finally {
      setProcessing(false);
    }
  };

  const closeCropModal = () => {
    if (pendingCrop) {
      URL.revokeObjectURL(pendingCrop.objectUrl);
    }
    setPendingCrop(null);
    dragRef.current = null;
  };

  const applyCrop = () => {
    if (!pendingCrop) return;
    try {
      const croppedDataUrl = renderCroppedDataUrl(
        pendingCrop,
        offset.x,
        offset.y,
        zoom,
        rotation,
      );
      setPreviewUrl(croppedDataUrl);
      setAvatarValue(croppedDataUrl);
      setAvatarAction("set");
      setLocalError(null);
      closeCropModal();
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Could not crop image.");
    }
  };

  const handleCropPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      baseX: offset.x,
      baseY: offset.y,
    };
  };

  const handleCropPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !pendingCrop) return;
    const rawX = dragRef.current.baseX + (event.clientX - dragRef.current.startX);
    const rawY = dragRef.current.baseY + (event.clientY - dragRef.current.startY);
    const clamped = getClampedOffset(
      rawX,
      rawY,
      pendingCrop.naturalWidth,
      pendingCrop.naturalHeight,
      rotation,
      zoom,
    );
    setOffset({ x: clamped.x, y: clamped.y });
  };

  const handleCropPointerUp = () => {
    dragRef.current = null;
  };

  const handleZoomChange = (nextZoom: number) => {
    setZoom(nextZoom);
    if (!pendingCrop) return;
    const clamped = getClampedOffset(
      offset.x,
      offset.y,
      pendingCrop.naturalWidth,
      pendingCrop.naturalHeight,
      rotation,
      nextZoom,
    );
    setOffset({ x: clamped.x, y: clamped.y });
  };

  const handleRotate = () => {
    const nextRotation = (rotation + 90) % 360;
    setRotation(nextRotation);
    if (!pendingCrop) return;
    const clamped = getClampedOffset(
      offset.x,
      offset.y,
      pendingCrop.naturalWidth,
      pendingCrop.naturalHeight,
      nextRotation,
      zoom,
    );
    setOffset({ x: clamped.x, y: clamped.y });
  };

  const handleRemovePhoto = () => {
    setLocalError(null);
    setPreviewUrl(null);
    setAvatarValue("");
    setAvatarAction("clear");
  };

  const activeCropLayout = pendingCrop
    ? getClampedOffset(
        offset.x,
        offset.y,
        pendingCrop.naturalWidth,
        pendingCrop.naturalHeight,
        rotation,
        zoom,
      )
    : null;

  return (
    <>
      <form action={action} className="form-grid">
        <input name="avatarAction" type="hidden" value={avatarAction} />
        <input name="avatarUrl" type="hidden" value={avatarValue} />

        {localError ? (
          <div className="notice warning" role="alert">
            {localError}
          </div>
        ) : null}

        <div className="field">
          <label htmlFor="profile-avatar-upload">Profile picture</label>
          <div className="profile-avatar-picker">
            {previewUrl ? (
              <button
                aria-label="Preview profile picture"
                className="profile-avatar-preview profile-avatar-preview-btn"
                style={{ background: avatarBg }}
                title="Click to view profile picture"
                type="button"
                onClick={() => setViewerOpen(true)}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  alt={defaultDisplayName || "Profile picture preview"}
                  className="profile-avatar-img"
                  src={previewUrl}
                />
              </button>
            ) : (
              <div className="profile-avatar-preview" style={{ background: avatarBg }}>
                <span className="profile-avatar-initials" style={{ fontSize: "1.25rem" }}>
                  {initials}
                </span>
              </div>
            )}

            <div className="profile-avatar-controls">
              <input
                ref={fileInputRef}
                accept="image/png,image/jpeg,image/webp,image/gif"
                aria-label="Upload profile picture"
                className="sr-only"
                id="profile-avatar-upload"
                style={{ display: "none" }}
                type="file"
                onChange={(e) => void handleFileChange(e)}
              />
              <div className="button-row" style={{ gap: "0.5rem" }}>
                <button
                  className="button ghost"
                  disabled={processing}
                  style={{ minHeight: "38px", padding: "0.42rem 0.95rem", fontSize: "0.85rem" }}
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {processing ? (
                    <>
                      <span aria-hidden="true" className="btn-spinner" />
                      <span>Opening…</span>
                    </>
                  ) : previewUrl ? (
                    "Change / Crop"
                  ) : (
                    "Upload & Crop"
                  )}
                </button>
                {previewUrl ? (
                  <button
                    className="button danger"
                    disabled={processing}
                    style={{ minHeight: "38px", padding: "0.42rem 0.95rem", fontSize: "0.85rem" }}
                    type="button"
                    onClick={handleRemovePhoto}
                  >
                    Remove
                  </button>
                ) : null}
              </div>
              <span className="subtle" style={{ fontSize: "0.76rem" }}>
                Drag &amp; zoom to crop before saving. Click any photo to view full size.
              </span>
            </div>
          </div>
        </div>

        <div className="field">
          <label htmlFor="displayName">Display name</label>
          <input
            required
            autoComplete="nickname"
            className="input"
            defaultValue={defaultDisplayName}
            id="displayName"
            maxLength={40}
            minLength={2}
            name="displayName"
            placeholder="How others will see you"
            type="text"
          />
          <span className="subtle" style={{ fontSize: "0.78rem" }}>
            2–40 characters. Shown in rooms and during auctions.
          </span>
        </div>

        <AuthSubmitButton label="Save changes" pendingLabel="Saving changes…" />
      </form>

      {/* Interactive Crop Modal */}
      {mounted && pendingCrop && activeCropLayout
        ? createPortal(
            <div
              aria-label="Crop profile picture"
              aria-modal="true"
              className="profile-lightbox-backdrop"
              role="dialog"
              onClick={closeCropModal}
            >
              <div
                className="profile-crop-card"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="profile-lightbox-header">
                  <strong>Crop profile picture</strong>
                  <button
                    className="button ghost"
                    style={{ minHeight: "34px", padding: "0.3rem 0.75rem", fontSize: "0.82rem" }}
                    type="button"
                    onClick={closeCropModal}
                  >
                    Cancel
                  </button>
                </div>

                <div
                  className="profile-crop-stage"
                  onPointerCancel={handleCropPointerUp}
                  onPointerDown={handleCropPointerDown}
                  onPointerMove={handleCropPointerMove}
                  onPointerUp={handleCropPointerUp}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    alt="Crop preview"
                    className="profile-crop-image"
                    draggable={false}
                    src={pendingCrop.objectUrl}
                    style={{
                      width: `${pendingCrop.naturalWidth}px`,
                      height: `${pendingCrop.naturalHeight}px`,
                      transform: `translate(-50%, -50%) translate3d(${activeCropLayout.x}px, ${activeCropLayout.y}px, 0) rotate(${rotation}deg) scale(${activeCropLayout.scale})`,
                    }}
                  />
                  <div aria-hidden="true" className="profile-crop-guide" />
                </div>

                <div className="profile-crop-controls">
                  <label className="profile-crop-zoom-row">
                    <span className="subtle">Zoom</span>
                    <input
                      aria-label="Crop zoom"
                      max={3}
                      min={1}
                      step={0.05}
                      type="range"
                      value={zoom}
                      onChange={(e) => handleZoomChange(Number(e.target.value))}
                    />
                  </label>

                  <div className="button-row" style={{ justifyContent: "space-between", width: "100%" }}>
                    <button
                      className="button ghost"
                      style={{ minHeight: "38px", padding: "0.42rem 0.9rem", fontSize: "0.84rem" }}
                      type="button"
                      onClick={handleRotate}
                    >
                      Rotate 90°
                    </button>
                    <button
                      className="button"
                      style={{ minHeight: "38px", padding: "0.42rem 1.05rem", fontSize: "0.84rem" }}
                      type="button"
                      onClick={applyCrop}
                    >
                      Apply crop
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* Lightbox Viewer for Form Preview Thumbnail */}
      {mounted && viewerOpen && previewUrl
        ? createPortal(
            <div
              aria-label="Profile picture viewer"
              aria-modal="true"
              className="profile-lightbox-backdrop"
              role="dialog"
              onClick={() => setViewerOpen(false)}
            >
              <div
                className="profile-lightbox-card"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="profile-lightbox-header">
                  <strong>{defaultDisplayName || "Profile picture"}</strong>
                  <button
                    aria-label="Close image viewer"
                    className="button ghost"
                    style={{ minHeight: "34px", padding: "0.3rem 0.75rem", fontSize: "0.82rem" }}
                    type="button"
                    onClick={() => setViewerOpen(false)}
                  >
                    Close
                  </button>
                </div>
                <div className="profile-lightbox-frame">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    alt={defaultDisplayName || "Profile picture"}
                    className="profile-lightbox-img"
                    src={previewUrl}
                  />
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
