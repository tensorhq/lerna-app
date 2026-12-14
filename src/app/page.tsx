'use client';

import { HealthChecking } from '@/components/HealthChecking';
import { HomeView } from '@/components/HomeView';
import { useHealthGate } from '@/components/useHealthGate';

export default function Home() {
  return useHealthGate() ? <HomeView /> : <HealthChecking />;
}
