import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { getBusinessDate, shiftDate } from '@/lib/businessDate';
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
