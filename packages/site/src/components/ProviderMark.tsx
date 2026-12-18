interface Props {
  slug: string;
  name: string;
  size?: "small" | "large";
  decorative?: boolean;
}

export default function ProviderMark({ slug, name, size, decorative }: Props) {
  return (
    <span className={`provider-mark ${size ? `provider-mark-${size}` : ""}`} title={name}>
      <img src={`/marks/${slug}.svg`} width="28" height="28" alt={decorative ? "" : name} />
    </span>
  );
}
