import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { getBusinessDate, shiftDate } from '@/lib/businessDate';
import { periodEnds } from '@/lib/marketHistory';
import AssetTrend, { assetSeries } from './AssetTrend';

afterEach(cleanup);

describe('总资产走势', () => {
  it('按上海日期排序，去重并以当日估值覆盖当天快照', () => {
    const series = assetSeries([
      {date:'2026-12-28', totalValue:123},
      {date:'2026-12-24T16:30:00Z', totalValue:110},
      {date:'2026-12-25', totalValue:100},
      {date:'2026-12-24', totalValue:0},
      {date:'2026-12-27', totalValue:7, dataQuality:{complete:false,issues:[]}},
      {date:'2026-12-29', totalValue:900},
      {date:'2026-12-26', totalValue:NaN},
    ], 140, '2026-12-28');
    expect(series).toEqual([
      {date:'2026-12-24',value:0}, {date:'2026-12-25',value:110}, {date:'2026-12-28',value:140},
    ]);
  });

  it('没有当日估值时不补零，单个日期不绘制趋势', () => {
    const records = [{date:shiftDate(getBusinessDate(),-1),totalValue:100}];
    render(<AssetTrend records={records} current={NaN}/>);
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByRole('link')).toHaveAttribute('href','/snapshots');
  });

  it('提供历史读数，窄区间记录不足时可以切回全部', () => {
    const old = shiftDate(getBusinessDate(),-60);
    render(<AssetTrend records={[{date:old,totalValue:100}]} current={200}/>);
    fireEvent.change(screen.getByRole('slider'),{target:{value:'0'}});
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toContain(old);
    fireEvent.click(screen.getByRole('button',{name:'1周'}));
    expect(screen.queryByRole('slider')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'查看全部'}));
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toContain('200.00');
  });
});

describe('收益与总资产切换', () => {
  it('有上年末基准时默认显示今年，缺项标明部分收益',()=>{
    const today=getBusinessDate();
    const start=periodEnds(today)[2];
    const returns=[{date:start,remaining:-1455000,scope:'partial',excluded:['理财']}];
    render(<AssetTrend records={[]} current={1200} returns={returns}/>);
    expect(screen.getByRole('button',{name:'今年'})).toHaveAttribute('aria-pressed','true');
    expect(screen.getByText('部分收益')).toBeInTheDocument();
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext',expect.stringContaining('-¥1,455,000.00'));
    fireEvent.click(screen.getByRole('button',{name:'1年'}));
    expect(screen.getByRole('button',{name:'1年'})).toHaveAttribute('aria-pressed','true');
  });

  it('没有快照也可显示净收益，切换区间后按首日归零', () => {
    const today = getBusinessDate();
    const returns = [60,5].map((day,i)=>({
      date:shiftDate(today,-day),remaining:i ? -30 : 200,scope:'stock',excluded:['手工理财'],
    }));
    render(<AssetTrend records={[]} current={1200} returns={returns}/>);
    fireEvent.click(screen.getByRole('button',{name:'1年'}));
    expect(screen.getByRole('slider',{name:'查看各日累计净收益'})).toHaveAttribute('aria-valuetext',expect.stringContaining('200.00'));
    expect(screen.getByText(/已跳过 1 项/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'1周'}));
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext',expect.stringContaining('30.00'));
    fireEvent.click(screen.getByRole('button',{name:'总资产'}));
    expect(screen.queryByRole('slider')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'累计净收益'}));
    expect(screen.getByRole('button',{name:'1周'})).toHaveAttribute('aria-pressed','true');
  });
});
