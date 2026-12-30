import type { KimiServiceConfigs } from '#/services/kimi-services';

/**
 * The settings Kimi sends every user, as `POST https://api.kimi.com/coding/v1/client_configs/batch` and
 * `/resource_configs` answered on 2026-12-30. They decide what users see, such as the question before the
 * model or the thinking effort changes. Record them again when the service changes them.
 */
export const OFFICIAL_CONFIGS: KimiServiceConfigs = {
  client: {
    model_switch_confirm: {
      enable: true,
      rules: [
        {
          from: '*',
          to: ['k3.1-pro-highspeed'],
          session_type: 'new',
          hint: { en: 'Note: K3.1 Pro Highspeed consumption is approximately 2x that of K3.1 Pro', zh: '注意：K3.1 Pro Highspeed 模型消耗量约为 K3.1 Pro 的 2 倍' },
        },
        {
          from: '*',
          to: ['k3.1-pro-highspeed'],
          session_type: 'old',
          hint: {
            en: 'Switching to K3.1 Pro Highspeed in this session may affect output quality. Choose how to continue',
            zh: '在已有会话中切换至 K3.1 Pro Highspeed 可能影响模型效果；请选择继续方式',
          },
          warning: { en: 'Note: K3.1 Pro Highspeed consumption is approximately 2x that of K3.1 Pro', zh: '注意：K3.1 Pro Highspeed 模型消耗量约为 K3.1 Pro 的 2 倍' },
        },
        {
          from: ['k3', 'k3-256k', 'kimi-for-coding', 'kimi-for-coding-highspeed', 'k3.2-flash'],
          to: ['k3.1-pro', 'k3.1-pro-highspeed'],
          session_type: 'old',
          hint: {
            en: 'Switching to a K3.1 series model in this session may affect output quality. Choose how to continue',
            zh: '在已有会话中切换至 K3.1 系列模型可能影响模型效果；请选择继续方式',
          },
        },
      ],
    },
    effort_switch_confirm: {
      descriptions: {
        enable: true,
        items: {
          low: { en: 'Light reasoning for simple tasks and quick iterations', zh: '轻量思考，适合简单任务和快速修改' },
          high: { en: 'Deeper reasoning for complex tasks, with higher token usage', zh: '更深入思考，适合复杂任务，Token 消耗更高' },
          max: {
            en: 'Maximum reasoning for the hardest tasks, with longer response times and higher token usage',
            zh: '最大思考强度，适合最复杂的任务，响应时间和 Token 消耗可能更高',
          },
        },
      },
      confirm: {
        enable: true,
        rules: [
          {
            from: ['low', 'high'],
            to: ['max'],
            session_type: 'new',
            hint: {
              en: "Switching to 'Max' thinking effort increases token usage. We recommend using 'High' thinking effort.",
              zh: "切换至 'Max' 思考强度会消耗更多 Token，建议使用 'High' 思考强度调用模型",
            },
          },
          {
            from: '*',
            to: '*',
            session_type: 'old',
            hint: {
              en: 'Switching thinking effort may affect output quality. It may also invalidate the current prompt cache and increase token usage',
              zh: '切换思考强度可能影响输出质量，也可能使当前提示词缓存失效，并消耗更多 Token',
            },
          },
        ],
      },
    },
    recommended_effort: { k3: {}, 'k3-256k': {}, 'k3.1-pro': {}, 'k3.1-pro-highspeed': {} },
    estimated_cache_duration: {
      config: {
        k3: { cache_duration: 1800, min_tokens_to_hint: 200_000 },
        'k3-256k': { cache_duration: 1800, min_tokens_to_hint: 200_000 },
        'k3.1-pro': { cache_duration: 1800, min_tokens_to_hint: 200_000 },
        'k3.2-flash': { cache_duration: 1800, min_tokens_to_hint: 200_000 },
        'kimi-for-coding': { cache_duration: 3600, min_tokens_to_hint: 200_000 },
        'k3.1-pro-highspeed': { cache_duration: 1800, min_tokens_to_hint: 200_000 },
        'kimi-for-coding-highspeed': { cache_duration: 3600, min_tokens_to_hint: 200_000 },
      },
      version: 1,
    },
    survey_popup: {
      probability: 0.2,
      on_for_models: ['kimi-for-coding', 'k3.2-flash'],
      long_context_probability: 0.5,
      long_context_trigger_mode: 'virtual_context',
      min_time_before_feedback_ms: 7_200_000,
      min_time_between_feedback_ms: 7_200_000,
      long_context_survey_threshold: 500_000,
      min_user_turns_before_feedback: 10,
      min_user_turns_between_feedback: 10,
      min_time_between_global_feedback_ms: 72_000_000,
    },
    feedback_form: {
      version: 1,
      reply_reasons: {
        negative: [
          { id: 'incorrect_or_incomplete', label: { en: 'Incorrect or incomplete result', zh: '结果不正确或不完整' } },
          { id: 'says_one_thing_does_another', label: { en: 'Says one thing, does another', zh: '声明与执行脱节' } },
          { id: 'hallucination', label: { en: 'Hallucination', zh: '幻觉' } },
          { id: 'reckless_overreach', label: { en: 'Reckless overreach', zh: '鲁莽越界' } },
          { id: 'didnt_answer_my_question', label: { en: "Didn't answer my question", zh: '答非所问' } },
          { id: 'troubleshooting_misses_the_point', label: { en: 'Troubleshooting misses the point', zh: '排查不抓重点' } },
        ],
        positive: [{ id: 'solved_problem', label: { en: 'Solved my problem', zh: '解决了我的问题' } }],
      },
      learn_more_url: { en: 'https://www.kimi.com/code/docs/en/kimi-code/feedback.html', zh: 'https://www.kimi.com/code/docs/kimi-code/feedback.html' },
    },
    permission_auto_review: { model: 'k3.2-flash', effort: 'low', timeout_ms: 30_000 },
  },
  resource: {
    client_banner: {
      banner_tips: [
        {
          banner_id: 'cli_banner_25_v1',
          banner_title: 'K2.8 Preview & K2.7 Code Highspeed',
          kfc_audience: { login: 'all', tiers: [], region: 'all' },
          banner_system: ['mac', 'win', 'linux'],
          banner_display: 'always',
          banner_enabled: true,
          banner_subtext: 'Run /model to select another available model before then',
          banner_end_time: '',
          banner_maintext: 'will retire on 2027-01-12 at 20:00 (UTC+8)',
          banner_platform: 'cli',
          banner_start_time: '',
          banner_max_version: '',
          banner_min_version: '',
          banner_display_ttl_hours: 24,
        },
      ],
    },
    desktop_announcement: { popups: [] },
  },
};
