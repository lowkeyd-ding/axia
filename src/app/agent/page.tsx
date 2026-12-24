'use client';

import AssistantChat from '@/components/AssistantChat';
import { usePrivacy } from '@/components/Privacy';
import { useResearchPortfolio } from '@/lib/hooks/useResearchPortfolio';

export default function AgentPage() {
  const {masked,setMasked}=usePrivacy();
  const {brief}=useResearchPortfolio(masked);
  if (!brief) return <main className="mx-auto mt-24 max-w-md text-center">
    <h1 className="text-lg font-semibold">研究对话已隐藏</h1>
    <button className="primary mt-5" onClick={()=>setMasked(false)}>显示金额并继续</button>
  </main>;
  return <main><AssistantChat full brief={brief}/></main>;
}
