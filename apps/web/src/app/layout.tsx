import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { Providers } from '@/components/Providers';
import './globals.css';

export const metadata: Metadata = {
  title: 'AskMyDocs',
  description: 'Grounded Q&A over your documents with verifiable citations.',
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Reading headers() ensures Next.js reads x-nonce dynamically per request for strict CSP
  await headers();

  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
