import { BlobAvatar } from "@/components/blob-avatar";

/** 018: the company's logo, or its letter. `logo`: the image's version (`logoHash`). Logos are drawn for a white page, so they get one in dark mode too. */
export function CompanyLogo({ id, name, logo, size = 32 }: { id: string; name: string; logo: string | null; size?: number }) {
  if (!logo) return <BlobAvatar seed={id} label={name} size={size} />;
  return (
    // Never through the image optimizer, which is off; decorative: the name stands next to it.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={`/api/companies/${id}/logo?v=${logo}`} alt="" width={size} height={size} loading="lazy" decoding="async" className="shrink-0 rounded-sm border border-border bg-white object-contain p-px" style={{ width: size, height: size }} />
  );
}
