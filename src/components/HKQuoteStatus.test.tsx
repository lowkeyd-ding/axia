import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { hkQuoteTime } from '@/lib/hkQuoteTime';
import { HKQuoteStatus } from './HKQuoteStatus';
import type { Position } from '@/types';

const date='2026-12-30';
const p:Position={id:'1',accountId:'a',symbol:'5.HK',assetType:'stock',quantity:1,avgCost:1,currentPrice:1,
  name:'HK',createdAt:date,updatedAt:date,quote:{timestamp:date+'T10:15:00+08:00',source:'test',tier:'realtime'}};
const at=(time:string)=>Date.parse(date+'T'+time+'+08:00');
afterEach(()=>{cleanup();vi.useRealTimers();});

it('derives age from the quote even for legacy realtime labels; respects lunch, close and half days',()=>{
  expect(hkQuoteTime(p,at('10:15:59'))?.label).toContain('实时');
  expect(hkQuoteTime(p,at('10:16:00'))?.label).toBe('延时 1 分钟');
  expect(hkQuoteTime(p,at('10:30:18'))?.label).toBe('延时 15 分钟');
  expect(hkQuoteTime(p,at('12:30:00'))?.label).toContain('午休');
  expect(hkQuoteTime(p,at('16:11:00'))?.label).toContain('已休市');
  expect(hkQuoteTime(p,Date.parse('2026-12-31T13:30:00+08:00'))?.label).toContain('已休市');
  expect(hkQuoteTime({...p,symbol:'600519'},at('10:30:00'))).toBeUndefined();
  expect(hkQuoteTime({...p,quote:{...p.quote!,tier:'manual'}},at('10:30:00'))).toBeUndefined();
});

it('updates the oldest holding on screen without refetching, and resets after a new quote',()=>{
  vi.useFakeTimers();
  vi.setSystemTime(at('10:15:45'));
  const {rerender}=render(<HKQuoteStatus positions={[p]}/>);
  expect(screen.getByText(/实时 · 不足/)).toBeInTheDocument();
  act(()=>vi.advanceTimersByTime(15_000));
  expect(screen.getByText(/延时 1 分钟/)).toBeInTheDocument();
  const newRow={...p,quote:{...p.quote!,timestamp:date+'T10:16:00+08:00'}};
  rerender(<HKQuoteStatus positions={[newRow,p]}/>);
  expect(screen.getByText(/1 笔延时/)).toBeInTheDocument();
  rerender(<HKQuoteStatus positions={[newRow]}/>);
  expect(screen.getByText(/实时 · 不足/)).toBeInTheDocument();
});
