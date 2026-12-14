import 'katex/dist/katex.min.css';
import './globals.css';
import { FindBar } from '@/components/FindBar';

export const metadata = { title: 'Lerna' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}<FindBar /></body>
    </html>
  );
}
