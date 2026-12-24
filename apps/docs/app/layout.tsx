import { RootProvider } from 'fumadocs-ui/provider/next';
import './global.css';

export const metadata = {
  // Absolute links for share images; set NEXT_PUBLIC_DOCS_ORIGIN to the public origin, e.g. https://docs.example.com
  metadataBase: new URL(process.env.NEXT_PUBLIC_DOCS_ORIGIN ?? 'http://localhost:3000'),
  title: {
    default: 'ScroSync Docs',
    template: '%s · ScroSync Docs',
  },
  description: 'Self-hosted watch history sync across streaming services, players and trackers.',
};

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col antialiased">
        <RootProvider>{children}</RootProvider>
      </body>
    </html>
  );
}
