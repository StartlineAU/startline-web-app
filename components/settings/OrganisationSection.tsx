"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { AtSign, Mail, Move, Phone, Upload } from "lucide-react";
import { useSettings } from "@/context/SettingsContext";
import { Skeleton } from "@/components/ui/skeleton";
import { uploadFile } from "@/lib/upload-client";
import { TYPE_MIMES } from "@/lib/upload-limits";
import {
  ErrorNote, FieldLabel, GroupHeading, SaveFooter, SectionShell, Switch, inputCls,
} from "@/components/settings/primitives";
import { DEFAULT_CONTACT_VISIBILITY } from "@/lib/organiser-contact";
import { useDragPosition } from "@/hooks/useDragPosition";

const linkBtnCls = "font-headline text-[11px] font-bold uppercase tracking-widest text-muted hover:text-light flex items-center gap-1 transition-colors disabled:opacity-40";
const Dot = () => <span className="text-white/20 text-xs">·</span>;

// ── ImageEditor ─────────────────────────────────────────────────────────────
// The cover and the logo are the same control at two shapes: pick a file, then
// optionally drag the picture to choose which part shows (useDragPosition).

function ImageEditor({
  shape, imageUrl, position, placeholder, uploading, hint,
  onPick, onPositionChange, onPositionCommit, onRemove,
}: {
  shape: "cover" | "logo";
  imageUrl: string; position: string; placeholder: React.ReactNode;
  uploading: boolean; hint?: string;
  onPick: () => void;
  onPositionChange: (p: string) => void;
  onPositionCommit: () => void;
  onRemove: () => void;
}) {
  const [reposition, setReposition] = useState(false);
  const active = reposition && Boolean(imageUrl);
  const { frameRef, handlers } = useDragPosition({ enabled: active, position, onChange: onPositionChange });

  const frame = (
    <div
      ref={frameRef}
      className={`relative overflow-hidden border border-dark-lighter select-none shrink-0
        ${shape === "cover" ? "h-28 w-full rounded-xl bg-dark-light" : "w-24 h-24 rounded-2xl bg-primary"}
        ${active ? "cursor-grab active:cursor-grabbing touch-none" : ""}`}
      {...handlers}
    >
      {imageUrl
        ? <Image src={imageUrl} alt="" fill draggable={false}
            className={`object-cover pointer-events-none ${shape === "cover" ? "brightness-[.62] saturate-110" : ""}`}
            style={{ objectPosition: position }} sizes={shape === "cover" ? "(max-width: 768px) 100vw, 520px" : "96px"} />
        : placeholder}
      {active && (
        <div className="absolute inset-0 bg-black/30 flex items-center justify-center pointer-events-none">
          <div className="flex items-center gap-1.5 bg-black/60 text-white rounded-lg px-2.5 py-1.5 font-headline text-[11px] font-bold uppercase tracking-wider">
            <Move className="w-3.5 h-3.5" /> {shape === "cover" && "Drag to reposition"}
          </div>
        </div>
      )}
      {uploading && (
        <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
          <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
        </div>
      )}
    </div>
  );

  const actions = (
    <div>
      <div className="flex items-center gap-2 flex-wrap">
        <button type="button" onClick={() => { setReposition(false); onPick(); }} disabled={uploading} className={linkBtnCls}>
          <Upload className="w-3 h-3" /> {uploading ? "Uploading…" : imageUrl ? "Change photo" : "Upload photo"}
        </button>
        {imageUrl && (
          <>
            <Dot />
            {reposition ? (
              <button type="button" onClick={() => { setReposition(false); onPositionCommit(); }}
                className="font-headline text-[11px] font-bold uppercase tracking-widest bg-primary text-dark px-3 py-1.5 rounded-md hover:opacity-90 transition-opacity">
                Done
              </button>
            ) : (
              <button type="button" onClick={() => setReposition(true)} className={linkBtnCls}>
                <Move className="w-3 h-3" /> Reposition
              </button>
            )}
            <Dot />
            <button type="button" onClick={() => { setReposition(false); onRemove(); }} disabled={uploading}
              className={linkBtnCls + " hover:text-red-400"}>
              Remove
            </button>
          </>
        )}
      </div>
      {hint && <p className="text-[11px] text-muted-dark mt-1">{hint}</p>}
    </div>
  );

  return shape === "cover"
    ? <div className="space-y-2">{frame}{actions}</div>
    : <div className="flex items-start gap-4">{frame}{actions}</div>;
}

// ── Organisation profile form ───────────────────────────────────────────────

interface ProfileForm {
  orgName: string; bio: string; contactName: string;
  contactEmail: string; phone: string; instagram: string;
  showContactName: boolean; showContactEmail: boolean; showContactPhone: boolean;
  logoUrl: string; logoPosition: string; coverImageUrl: string; coverPosition: string;
}

type ImageFields = Pick<ProfileForm, "logoUrl" | "logoPosition" | "coverImageUrl" | "coverPosition">;

const EMPTY_FORM: ProfileForm = {
  orgName: "", bio: "", contactName: "", contactEmail: "",
  phone: "", instagram: "",
  showContactName:  DEFAULT_CONTACT_VISIBILITY.name,
  showContactEmail: DEFAULT_CONTACT_VISIBILITY.email,
  showContactPhone: DEFAULT_CONTACT_VISIBILITY.phone,
  logoUrl: "", logoPosition: "50% 50%", coverImageUrl: "", coverPosition: "50% 50%",
};

const TITLE = "Organisation profile";
const DESCRIPTION = "How your organisation appears to athletes, and who we contact about your events.";

export default function OrganisationSection() {
  const { notifyProfileSaved } = useSettings();
  const router = useRouter();
  const [form,      setForm]      = useState<ProfileForm>(EMPTY_FORM);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "failed">("loading");
  const [saving,    setSaving]    = useState(false);
  const [saved,     setSaved]     = useState(false);
  const [error,     setError]     = useState("");
  const [uploading, setUploading] = useState<"logo" | "cover" | null>(null);
  // Only an owner can change the contact email; the server enforces it too.
  const [isOwner,   setIsOwner]   = useState(false);
  const logoRef  = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // A late reply must not land on top of what has been typed since: in
    // development the effect runs twice, and the second fetch did exactly that.
    let cancelled = false;
    fetch("/api/organiser/profile")
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (cancelled) return;
        if (!data) { setLoadState("failed"); return; }
        setIsOwner(data.role === "OWNER");
        setForm({
          orgName:       data.orgName       ?? "",
          bio:           data.bio           ?? "",
          contactName:   data.contactName   ?? "",
          contactEmail:  data.contactEmail  ?? "",
          phone:         data.phone         ?? "",
          instagram:     data.instagram ? `@${data.instagram}` : "",
          showContactName:  data.showContactName  ?? DEFAULT_CONTACT_VISIBILITY.name,
          showContactEmail: data.showContactEmail ?? DEFAULT_CONTACT_VISIBILITY.email,
          showContactPhone: data.showContactPhone ?? DEFAULT_CONTACT_VISIBILITY.phone,
          logoUrl:       data.logoUrl       ?? "",
          logoPosition:  data.logoPosition  ?? "50% 50%",
          coverImageUrl: data.coverImageUrl ?? "",
          coverPosition: data.coverPosition ?? "50% 50%",
        });
        setLoadState("ready");
      })
      .catch(() => { if (!cancelled) setLoadState("failed"); });
    return () => { cancelled = true; };
  }, []);

  const patch = (p: Partial<ProfileForm>) => setForm(f => ({ ...f, ...p }));

  const confirmSaved = () => {
    setSaved(true);
    notifyProfileSaved();
    router.refresh();
    setTimeout(() => setSaved(false), 2500);
  };

  // Images save on their own, the moment they change, and leave the text
  // fields alone until Save is pressed.
  const saveImage = async (fields: Partial<ImageFields>, failure: string) => {
    setError("");
    try {
      const res = await fetch("/api/organiser/profile", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v || null]))),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? failure); return false; }
      patch(fields);
      confirmSaved();
      return true;
    } catch {
      setError(failure);
      return false;
    }
  };

  const handleUpload = async (file: File, type: "logo" | "cover") => {
    const failure = type === "logo" ? "Logo upload failed." : "Cover upload failed.";
    setUploading(type); setError("");
    try {
      const url = await uploadFile(file, type);
      await saveImage(type === "logo" ? { logoUrl: url } : { coverImageUrl: url }, failure);
    } catch (err) {
      setError(err instanceof Error ? err.message : failure);
    } finally {
      setUploading(null);
    }
  };

  const handleSave = async () => {
    setSaving(true); setError("");
    try {
      const res = await fetch("/api/organiser/profile", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "Save failed."); return; }
      if ("instagram" in data) patch({ instagram: data.instagram ? `@${data.instagram}` : "" });
      confirmSaved();
    } catch { setError("Something went wrong. Please try again."); }
    finally { setSaving(false); }
  };

  if (loadState === "loading") {
    return (
      <SectionShell title={TITLE} description={DESCRIPTION}>
        <div className="space-y-6" role="status" aria-label="Loading profile">
          <Skeleton className="h-28 w-full rounded-xl" />
          <div className="flex gap-4">
            <Skeleton className="h-24 w-24 rounded-2xl shrink-0" />
            <div className="flex-1 space-y-2 pt-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-28" />
            </div>
          </div>
          <Skeleton className="h-11 w-full rounded-lg" />
          <Skeleton className="h-24 w-full rounded-lg" />
        </div>
      </SectionShell>
    );
  }

  if (loadState === "failed") {
    return (
      <SectionShell title={TITLE} description={DESCRIPTION}>
        <ErrorNote>Your organisation could not be loaded. Close settings and try again.</ErrorNote>
      </SectionShell>
    );
  }

  const initial = (form.orgName || "O").charAt(0).toUpperCase();

  return (
    <SectionShell
      title={TITLE}
      description={DESCRIPTION}
      footer={<SaveFooter saving={saving} saved={saved} disabled={uploading !== null} onSave={handleSave} />}
    >
      <div className="space-y-8">

        {/* Photos */}
        <div>
          <GroupHeading>Photos</GroupHeading>
          <div className="mb-5">
            <FieldLabel label="Cover photo" hint="Recommended 1200×400" />
            <ImageEditor
              shape="cover" imageUrl={form.coverImageUrl} position={form.coverPosition}
              uploading={uploading === "cover"}
              placeholder={
                <div className="absolute inset-0 opacity-15" style={{ backgroundImage: "radial-gradient(circle at 20% 50%, #b3e153 0%, transparent 50%), radial-gradient(circle at 80% 20%, #86efac 0%, transparent 40%)" }} />
              }
              onPick={() => coverRef.current?.click()}
              onPositionChange={pos => patch({ coverPosition: pos })}
              onPositionCommit={() => saveImage({ coverPosition: form.coverPosition }, "Could not save the cover position.")}
              onRemove={() => saveImage({ coverImageUrl: "" }, "Could not remove the cover photo.")}
            />
            <input ref={coverRef} type="file" accept={TYPE_MIMES.cover.join(",")} className="sr-only"
              onChange={e => { const f = e.target.files?.[0]; if (f) handleUpload(f, "cover"); e.target.value = ""; }} />
          </div>
          <div>
            <FieldLabel label="Logo" />
            <ImageEditor
              shape="logo" imageUrl={form.logoUrl} position={form.logoPosition}
              uploading={uploading === "logo"} hint="JPG, PNG or WebP, square recommended."
              placeholder={
                <span className="font-headline font-black italic text-2xl text-dark flex items-center justify-center w-full h-full">{initial}</span>
              }
              onPick={() => logoRef.current?.click()}
              onPositionChange={pos => patch({ logoPosition: pos })}
              onPositionCommit={() => saveImage({ logoPosition: form.logoPosition }, "Could not save the logo position.")}
              onRemove={() => saveImage({ logoUrl: "" }, "Could not remove the logo.")}
            />
            <input ref={logoRef} type="file" accept={TYPE_MIMES.logo.join(",")} className="sr-only"
              onChange={e => { const f = e.target.files?.[0]; if (f) handleUpload(f, "logo"); e.target.value = ""; }} />
          </div>
        </div>

        {/* Organisation */}
        <div>
          <GroupHeading>Organisation</GroupHeading>
          <div className="space-y-4">
            <div>
              <FieldLabel label="Organisation name" required htmlFor="settings-org-name" />
              <input id="settings-org-name" className={inputCls} value={form.orgName}
                onChange={e => patch({ orgName: e.target.value })} placeholder="e.g. Endurance Events Australia" />
            </div>
            <div>
              <FieldLabel label="About" hint={`${form.bio.length}/600`} htmlFor="settings-org-bio" />
              <textarea id="settings-org-bio" className={`${inputCls} resize-none`}
                rows={4} maxLength={600} value={form.bio} onChange={e => patch({ bio: e.target.value })}
                placeholder="Tell athletes what you run and who you are…" />
            </div>
          </div>
        </div>

        {/* Contact */}
        <div>
          <GroupHeading>Contact</GroupHeading>
          <div className="space-y-4">
            <div>
              <FieldLabel label="Contact name" required htmlFor="settings-org-contact" />
              <input id="settings-org-contact" className={inputCls} value={form.contactName}
                onChange={e => patch({ contactName: e.target.value })} placeholder="Full name" />
            </div>
            <div>
              <FieldLabel label="Contact email" required htmlFor="settings-org-email" />
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-dark" />
                <input id="settings-org-email" className={`${inputCls} pl-9`} type="email" value={form.contactEmail}
                  readOnly={!isOwner} aria-describedby={isOwner ? undefined : "settings-org-email-note"}
                  onChange={e => patch({ contactEmail: e.target.value })} placeholder="events@yourorg.com.au" />
              </div>
              {!isOwner && (
                <p id="settings-org-email-note" className="text-[12px] text-muted-dark mt-1.5">
                  Only an Owner can change the contact email.
                </p>
              )}
            </div>
            <div>
              <FieldLabel label="Contact phone" required htmlFor="settings-org-phone" />
              <div className="relative">
                <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-dark" />
                <input id="settings-org-phone" className={`${inputCls} pl-9`} type="tel" value={form.phone}
                  onChange={e => patch({ phone: e.target.value })} placeholder="+61 4xx xxx xxx" />
              </div>
            </div>
            <div>
              <FieldLabel label="Instagram" hint="Optional" htmlFor="settings-org-instagram" />
              <div className="relative">
                <AtSign className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-dark" />
                <input id="settings-org-instagram" className={`${inputCls} pl-9`} value={form.instagram}
                  aria-describedby="settings-org-instagram-note" autoCapitalize="none" spellCheck={false}
                  onChange={e => patch({ instagram: e.target.value })} placeholder="@yourorg or instagram.com/yourorg" />
              </div>
              <p id="settings-org-instagram-note" className="text-[12px] text-muted-dark mt-1.5">
                Always shown to athletes on your event pages, profile and tickets when set.
              </p>
            </div>
          </div>

          {/* Organisers asked to choose what athletes see. Phone starts off: it
              is often someone's own mobile. Saved with the fields above. */}
          <div className="mt-5 border border-dark-lighter rounded-lg p-4" data-testid="contact-visibility">
            <div className="font-headline text-[12px] font-bold uppercase tracking-widest text-muted-light">Shown to athletes</div>
            <p className="text-[11px] text-muted-dark mt-0.5 mb-2">
              On your event pages and on entrants&apos; tickets. Each event can change this in its listing.
            </p>
            {([
              ["showContactName",  "contact-show-name",  "Show name"],
              ["showContactEmail", "contact-show-email", "Show email"],
              ["showContactPhone", "contact-show-phone", "Show phone"],
            ] as const).map(([key, id, label]) => (
              <div key={key} className="flex items-center justify-between gap-4 py-2.5 border-b border-dark-lighter last:border-0">
                <span id={id} className="font-headline text-[12px] font-bold uppercase tracking-widest text-muted-light">{label}</span>
                <Switch checked={form[key]} onChange={() => patch({ [key]: !form[key] })} labelledBy={id} />
              </div>
            ))}
          </div>
        </div>

        {error && <ErrorNote>{error}</ErrorNote>}
      </div>
    </SectionShell>
  );
}
