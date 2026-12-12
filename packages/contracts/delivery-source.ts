import type { Compliance, RequirementValidity, ReviewProgress, RiskLevel, StandardEntry } from './tender.ts';

export interface DeliverySource {
  id: string; name: string; section: string; text: string; page?: number; version?: string;
  example?: boolean; anchor?: string; documentKey?: string;
  /** 解析出的需求才有：整理后的要求、能否达成（交付物主责在待办里填） */
  clauseKey?: string; refined?: string; manual?: boolean; validity?: RequirementValidity;
  compliance?: Compliance; deviation?: string; clarification?: string; complianceBy?: string; complianceAt?: string;
  basis?: string; reviewProgress?: ReviewProgress; riskBase?: RiskLevel | 'none'; riskLevel?: RiskLevel | 'none'; riskAdjust?: string;
  /** 所属审查项，查历史参考用 */
  reviewItem?: string; firstRound?: boolean; missingPoints?: string[];
  standards?: StandardEntry[];
}
