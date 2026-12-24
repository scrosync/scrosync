import Image, { type StaticImageData } from 'next/image';

/** A screenshot of the real app at phone size, showing the sample library. */
export function Shot({ src, alt, priority, className = '', sizes = '(min-width: 1024px) 380px, 78vw' }: {
  src: StaticImageData;
  alt: string;
  priority?: boolean;
  className?: string;
  sizes?: string;
}) {
  return (
    <div className={`overflow-hidden rounded-[36px] border border-white/12 bg-surface shadow-[0_40px_90px_-20px_rgba(0,0,0,0.8)] ${className}`}>
      <Image src={src} alt={alt} priority={priority} sizes={sizes} className="block h-auto w-full" />
    </div>
  );
}
