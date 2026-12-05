import type { ChecklistModule } from '../../../../packages/contracts/tender.ts';

const assignments: Record<string, [string, string?]> = {
  '01 总体与投标管理': ['BSPD'],
  '02 技术要求': ['SC'],
  '03 工程与设计': ['SC'],
  '04 测试、检验与调试': ['PM', 'QA'],
  '05 供货范围与接口管理': ['PM'],
  '06 项目执行与交付': ['PM'],
  '07 商务要求': ['SLS', 'BSPD'],
  '08 合同要求': ['BSPD'],
  '09 质量要求': ['QA'],
  '10 HSE 与环保要求': ['BSPD'],
  '11 法规与合规': ['BSPD'],
  '12 质保、售后服务与 LTSA': ['AMD'],
};

export function applyDorDefaults(modules: ChecklistModule[]) {
  for (const module of modules) {
    const assignment = assignments[module.name];
    if (!assignment) continue;
    const [owner, supporter] = assignment;
    module.defaults = { ...module.defaults, owner, supporters: supporter ? [supporter] : [] };
  }
}
