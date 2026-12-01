export const publicationPurposes = [
  ["full_text", "论文全文"],
  ["front_cover", "刊物封面"],
  ["back_cover", "封底"],
  ["copyright_page", "版权页"],
  ["contents", "目录"],
] as const;

export const bookPurposes = [
  ["cover", "封面"],
  ["back_cover", "封底"],
  ["copyright_page", "版权页"],
  ["contents", "目录"],
  ["first_page", "正文第一页"],
] as const;

export const projectPurposes = [
  ["approval_notice", "立项通知"],
  ["completion_certificate", "结题证明"],
  ["task_statement", "任务书"],
  ["contract", "合同"],
] as const;
