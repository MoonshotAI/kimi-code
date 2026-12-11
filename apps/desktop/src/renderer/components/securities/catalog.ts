export type SecuritiesRole = 'research' | 'wealth';

export interface SecuritiesSkill {
  id: string;
  title: string;
  category: string;
  symbol: string;
  source: 'org' | 'public' | 'mine';
  publisher: string;
  description: string;
  role?: SecuritiesRole;
  featured?: boolean;
  date: string;
  input: string;
  output: string;
  prompt: string;
}

export const securitiesRoles = [
  { id: 'research', title: '证券分析师', topics: '晨会 · 行业 · 公司' },
  { id: 'wealth', title: '投资顾问', topics: '客户回访 · 账户服务' },
] as const;

export const securitiesCategories = [
  '晨会简报',
  '行业研究',
  '公司研究',
  '财务分析',
  '公告研报',
  '固定收益',
  '客户服务',
  '投行与路演',
  '会议整理',
];

export const securitiesSkills: readonly SecuritiesSkill[] = [
  {
    id: 'morning',
    title: '晨会简报',
    category: '晨会简报',
    symbol: '晨',
    source: 'org',
    publisher: '华泰研序',
    description:
      '把多股行情、重要公告与研究观点，整理成一页有据可查的晨会简报。',
    role: 'research',
    featured: true,
    date: '12-10',
    input: '关注证券、行情区间与研究材料',
    output: '可编辑的晨会简报',
    prompt:
      '根据已选行情准备一份晨会简报。请先确认关注证券、行情区间和研究材料，按市场概览、重点公司、重要公告、研究观点和风险提示组织，逐项保留数据口径、日期与原文出处。',
  },
  {
    id: 'industry',
    title: '每日行业情报',
    category: '行业研究',
    symbol: '行',
    source: 'org',
    publisher: '华泰研序',
    description: '跟踪关注公司的公告，只提炼重要变化，附上原文与待核实事项。',
    role: 'research',
    featured: true,
    date: '12-10',
    input: '关注公司与公告资料',
    output: '行业变化摘要与来源清单',
    prompt:
      '帮我阅读今天关注的公司的公告，只告诉我发生了哪些重要变化，并附上原文出处。先确认关注公司、行业、日期和资料范围，区分事实、影响判断与待核实事项。',
  },
  {
    id: 'review',
    title: '研究报告检查',
    category: '公告研报',
    symbol: '核',
    source: 'org',
    publisher: '华泰研序',
    description: '逐项核对研报中的数字、日期和引用，定位依据并给出修改建议。',
    role: 'research',
    featured: true,
    date: '12-09',
    input: '报告草稿与引用资料',
    output: '核查问题清单与修改建议',
    prompt:
      '帮我检查研究报告中的数字、日期和引用。请先确认报告草稿和引用资料，按原文位置、问题、核查依据、修改建议列出清单，保留文件页码或单元格，对无法核实的内容明确标注。',
  },
  {
    id: 'followup',
    title: '智能客户回访',
    category: '客户服务',
    symbol: '访',
    source: 'org',
    publisher: '华泰研序',
    description: '从上次沟通与今日待办出发，整理回访优先级和客户沟通要点。',
    role: 'wealth',
    featured: true,
    date: '12-10',
    input: '获授权的客户沟通记录',
    output: '今日回访清单与沟通草稿',
    prompt:
      '帮我整理今天需要回访的客户，列出每个人上次沟通的内容和今天需要处理的事情。请先确认已授权的沟通记录与今日待办，按优先级整理回访清单、沟通要点和后续行动。',
  },
  {
    id: 'account',
    title: '客户账户解释',
    category: '客户服务',
    symbol: '账',
    source: 'org',
    publisher: '华泰研序',
    description: '区分资金进出、持仓变化与费用，用客户听得懂的话说明账户变化。',
    role: 'wealth',
    featured: true,
    date: '12-09',
    input: '获授权的账户与资金记录',
    output: '客户可读的账户变化说明',
    prompt:
      '帮我分析所选客户的账户变化，用客户听得懂的话解释原因。请先确认已授权的账户、比较区间和资金记录，分别核对资金进出、持仓变化、价格变化与费用，列出计算依据和待核实项。',
  },
  {
    id: 'company',
    title: '公司研究一页纸',
    category: '公司研究',
    symbol: '司',
    source: 'public',
    publisher: '研序技能库',
    description:
      '梳理主营业务、竞争优势、关键财务指标与风险，搭建公司研究框架。',
    role: 'research',
    featured: true,
    date: '12-08',
    input: '公司名称、研究区间与公司资料',
    output: '公司研究一页纸提纲',
    prompt:
      '请为【公司名称】整理一页纸研究框架，包含主营业务、竞争格局、关键财务指标、风险与待核实问题。先列出需要补充的资料，保留来源与日期，不补造数据。',
  },
  {
    id: 'finance',
    title: '财报质量分析',
    category: '财务分析',
    symbol: '财',
    source: 'public',
    publisher: '研序技能库',
    description:
      '沿着收入、利润和现金流阅读财报，列出需要进一步验证的财务问题。',
    date: '12-08',
    input: '财务报表、报告期与比较口径',
    output: '财报阅读与核查清单',
    prompt:
      '请围绕【公司名称】的【报告期】财报，建立收入、利润、现金流、应收账款的核查清单。先确认数据与比较口径，再区分事实、推断和待核实项。',
  },
  {
    id: 'valuation',
    title: '可比公司估值',
    category: '财务分析',
    symbol: '估',
    source: 'public',
    publisher: '研序技能库',
    description: '明确可比公司与估值口径，整理指标对照表和差异解释框架。',
    date: '12-07',
    input: '目标公司、可比公司与估值时点',
    output: '可比指标表与差异分析提纲',
    prompt:
      '请为【目标公司】建立可比公司估值分析框架，先确认可比公司、估值时点、币种和统计口径。列出所需指标与资料，不填入未经核实的估值数字。',
  },
  {
    id: 'credit',
    title: '信用债主体研究',
    category: '固定收益',
    symbol: '债',
    source: 'public',
    publisher: '研序技能库',
    description: '从偿债能力、现金流与债务结构入手，组织信用主体研究所需材料。',
    date: '12-06',
    input: '主体名称、财务资料与债券文件',
    output: '信用研究提纲与核查要点',
    prompt:
      '请为【发债主体】建立信用研究提纲，覆盖经营情况、现金流、债务结构与偿债安排。先列资料清单，对未知信息标注待核实，不推断信用评级。',
  },
  {
    id: 'weekly',
    title: '行业周报提纲',
    category: '行业研究',
    symbol: '周',
    source: 'public',
    publisher: '研序技能库',
    description: '串联一周政策、供需与公司动态，让行业跟踪形成连续的研究记录。',
    date: '12-05',
    input: '行业、时间范围与周度资料',
    output: '行业周报提纲',
    prompt:
      '请为【行业】的【起止日期】整理周报提纲，按政策、供需、公司动态、风险和下周跟踪事项组织，并列出每部分需要补充的来源。',
  },
  {
    id: 'missing',
    title: '项目资料自动检查',
    category: '投行与路演',
    symbol: '项',
    source: 'org',
    publisher: '华泰研序',
    description: '对照应交目录与已收底稿，列出缺件、待更新材料及补充资料通知。',
    date: '12-09',
    input: '项目资料清单与收件记录',
    output: '缺件清单与补充资料通知草稿',
    prompt:
      '请对照项目应交目录与已收底稿，检查缺件、版本和有效期，列出缺件清单与补充资料通知草稿，并保留文件出处。',
  },
  {
    id: 'crosscheck',
    title: '多份文件数据核对',
    category: '财务分析',
    symbol: '比',
    source: 'org',
    publisher: '华泰研序',
    description: '核对合同与报表中的金额、单位和口径，定位到文件页码与单元格。',
    date: '12-09',
    input: '待核对合同、报表与对应口径',
    output: '跨文件差异清单',
    prompt:
      '请核对所提供合同与报表中的金额、单位、日期和统计口径，按文件页码或单元格列出跨文件差异及核查依据。',
  },
  {
    id: 'roadshow',
    title: '机构客户路演准备',
    category: '投行与路演',
    symbol: '演',
    source: 'org',
    publisher: '华泰研序',
    description: '核对研报发布版本与分发范围，为机构客户准备可使用的路演资料。',
    date: '12-08',
    input: '路演主题、客户范围与研报材料',
    output: '路演资料清单',
    prompt:
      '请围绕路演主题与客户范围，核对研报发布版本、有效期和分发权限，整理可使用的路演资料清单，标注需补充授权的材料。',
  },
  {
    id: 'meeting',
    title: '会议纪要整理',
    category: '会议整理',
    symbol: '会',
    source: 'org',
    publisher: '华泰研序',
    description: '汇集会议转录、纪要与行动项，保留原始出处并沉淀到资料库。',
    date: '12-10',
    input: '会议转录或已有纪要',
    output: '关联会议的转录、纪要与行动项',
    prompt:
      '请根据提供的会议转录或已有纪要，整理会议主题、讨论结论、分歧、待核实事项和行动项。保留原始出处，逐项注明负责人和期限，缺失信息标为待补充。',
  },
];

export const securitiesPlugins = [
  {
    id: 'market',
    title: 'Kimi Datasource',
    category: '行情数据',
    symbol: '数',
    description: '查询证券行情与基础资料，为图表和研究结论提供数据依据。',
    input: '证券代码、交易市场、时间范围与数据口径',
    detail:
      '接入行情数据服务后，可在对话中查询行情。需确认数据覆盖、数据时效和使用授权。',
    match: ['kimi-datasource', 'Kimi Datasource'],
  },
  {
    id: 'announcements',
    title: '公司公告',
    category: '公告资讯',
    symbol: '告',
    description: '按公司、公告类型与时间检索披露文件，保留原文出处。',
    input: '公司或证券代码、公告类型与时间范围',
    detail:
      '接入公告数据服务后，可按证券与时间范围检索公告。需确认服务地址、数据覆盖和使用授权。',
    match: ['company-announcements', '公司公告'],
  },
  {
    id: 'documents',
    title: '工作台材料',
    category: '文档资料',
    symbol: '文',
    description: '在工作台内引用公告、报告、项目文件与客户沟通材料。',
    input: '当前工作台文件或上传的材料',
    detail:
      '通过对话输入框添加材料，或选择工作台内的文件，在对话中引用与核查。',
    match: ['workspace-documents', '工作台材料'],
  },
  {
    id: 'knowledge',
    title: '企业知识库',
    category: '文档资料',
    symbol: '库',
    description: '检索机构内部研究资料与业务文档，按资料权限返回结果。',
    input: '知识库地址、账号权限与可访问范围',
    detail:
      '接入机构知识库后，可在对话中检索与引用已授权资料。需确认知识库地址、账号权限与可访问范围。',
    match: ['enterprise-knowledge', '企业知识库'],
  },
  {
    id: 'accounts',
    title: '客户与账户',
    category: '客户数据',
    symbol: '客',
    description: '读取获授权的沟通、持仓和资金记录，支持回访与账户解释。',
    input: '机构配置的数据服务与客户访问授权',
    detail:
      '真实客户与账户数据需要单独授权。需由机构配置数据服务和对应客户访问范围。',
    match: ['client-accounts', '客户与账户'],
  },
  {
    id: 'meetings',
    title: '会议服务',
    category: '会议服务',
    symbol: '会',
    description: '导入或同步会议转录与纪要，将讨论资料关联到后续工作。',
    input: '会议转录、纪要或会议服务配置',
    detail:
      '可以在对话中上传会议转录或纪要。同步会议服务需要配置服务地址与账号权限。',
    match: ['meeting-service', '会议服务'],
  },
] as const;

export function securitiesTaskPrompt(
  skill: SecuritiesSkill,
  context: { company: string; period: string; materials: string },
): string {
  return [
    skill.prompt,
    context.company.trim() && `研究对象或客户范围为${context.company.trim()}。`,
    context.period.trim() && `时间范围为${context.period.trim()}。`,
    context.materials.trim() && `资料范围为${context.materials.trim()}。`,
    `预期产物为${skill.output}。缺少必要资料或授权时，先列出需要补充的内容。仅使用实际取得的数据，逐条保留来源与日期，无法核实的内容明确标注。完成后将产物保存为工作台内可编辑的 Markdown 文件，并提供文件链接。`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
