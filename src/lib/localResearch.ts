import { stress, type Brief } from './portfolioBrief';

export function localAnswer(q:string,b:Brief,scenario?:string) {
  if (!b.usable) return '完整分析需要正的总资产和有效的估值。请先检查余额、持仓价格和汇率。';
  if (scenario && /情景|压力测试/.test(q)) return scenario+' 这是单因素模拟，实际结果还会受其他资产和汇率变化影响。';
  if (/外币|汇率|港币|美元/.test(q)) {
    if (!b.fx.length) return '按账本的计价币种统计，当前没有外币资产。';
    return b.fx.map(([currency,value])=>currency+' 资产（含现金）占总资产的 '+(100*value/b.total).toFixed(2)+
      '%。若该币种对人民币贬值 5%，其他条件不变，总资产变动 '+(-5*value/b.total).toFixed(2)+'%。').join('\n');
  }
  if (/收益|回报|盈亏/.test(q)) return b.summary.split('\n').find(line=>line.startsWith('组合简易收益率')) || '暂缺收益率。';
  if (/集中|重仓|下跌|跌幅/.test(q)) {
    if (!b.top) return '目前只有账户余额，没有持仓。';
    const test=stress(b,0,10);
    return '最大持仓为'+b.top.name+'，占投资资产的 '+(100*b.top.value/b.invested).toFixed(1)+'%，占总资产的 '+
      (100*b.top.value/b.total).toFixed(1)+'%。按下跌 10% 举例，其他条件不变，总资产将减少 '+Math.abs(test?.impact ?? 0).toFixed(2)+'%。';
  }
  if (/配置|目标|比例/.test(q)) return b.summary.split('\n').slice(1,6).join('\n');
  return '当前仅提供本地计算，可以询问持仓集中度、汇率影响、资产配置或收益表现。';
}
