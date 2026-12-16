import {readTaskClarification,taskPlanMode,taskPlanIsRecurring} from '../renderer/task-proposal.js';

const scheduleWord=/(?:定时|计划|周期|定期|调度|自动化)任务|定时计划|\b(?:scheduled task|cron job|recurring task)\b/i;
const cadence=/(?:每(?:天|日|周|星期|个?月|季度|年|隔|\s*\d+\s*(?:分钟|小时|天))|工作日|定时|定期|按时|周期性|\b(?:every|daily|weekly|monthly|cron)\b)/i;
const action=/(?:帮我|给我|替我|请|自动|运行|执行|整理|清理|生成|汇总|检查|导出|备份|发送|处理|同步|抓取|保存|计算|分析|提醒|统计|刷新|更新|产出|\b(?:run|generate|export|check|send|summarize|back up)\b)/i;
const create=/(?:创建|新建|建立|添加|设置|设个|设一个|设成|设为|定个|定一个|做成|转成|保存为|安排|建个|建一个|加入|加个|加一个|\b(?:create|schedule|set up|add)\b)/i;
const cancelTask=/(?:不要|不用|无需|不需要|不想|先不|先别|别|暂不|禁止|不)\s*(?:帮我)?\s*(?:(?:创建|新建|添加|安排|设置|设个|设一个|设成|设为|建立)(?:.{0,10})(?:任务|计划|定时)|(?:定时|自动运行)(?=$|[，。！；,.;!?])|(?:创建|新建|添加|设置)(?=$|[，。！；,.;!?]))|^(?:取消|删除|停用|暂停|cancel\b|disable\b|delete\b|stop\b)|\b(?:don.t|do not)\s+(?:create|schedule|set up)\b/i;
const information=/^(?:请问|想了解|我想了解|解释|介绍|告诉我|说说|评估|分析一下|对比|比较|举例|示例|举个例子|(?:什么是|如何|怎么|怎样|为什么|是否支持|能否支持)|(?:how|what|why|explain|compare|show me an example)\b)/i;
const support=/(?:支持|原理|区别|怎么|如何|为什么|是什么|可行吗|有必要吗|\b(?:support|explain|example)\b)/i;
const manual=/(?:手动(?:触发|运行|执行|任务)|只手动|仅手动|\bmanual(?:ly)?\b)/i;

const directive=raw=>raw.normalize('NFKC')
  .replace(/```[\s\S]*?(?:```|(?![\s\S]))|~~~[\s\S]*?(?:~~~|(?![\s\S]))|`[^`]*`|^[\t ]*>.*$/gm,' ')
  .replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"\n]*"/g,' ')
  .trim();

export function detectChatTaskIntent(raw,previous=null){
  if(typeof raw!=='string'||!raw.trim())return null;
  const text=directive(raw);
  if(!text||cancelTask.test(text)||information.test(text))return null;
  const direct=/^(?:请|帮我|给我|替我|创建|新建|加个|设置|安排|能不能帮我|可以帮我|(?:please|can you|create|schedule|set up)\b)/i.test(text);
  if(!direct&&(support.test(text)||/(?:能|可以|是否)创建.*(?:吗|么|[?？])$/.test(text)))return null;
  const explicit=scheduleWord.test(text)&&create.test(text);
  const wantsManual=manual.test(text)&&create.test(text)&&/任务|\btask\b/i.test(text);
  // Allow usual short Chinese/English recurring requests without requiring the phrase "定时任务".
  const codeOnly=/^(?:(?:请|帮我|给我)\s*)?(?:写|编写|给我|提供|生成)(?:一个|一段|一份|个)?\s*(?:可|能)?(?:实现|用于)?[^，。；]{0,24}(?:脚本|代码|命令|示例)/.test(text);
  const recurring=!codeOnly&&cadence.test(text)&&(action.test(text)||(create.test(text)&&/任务|\btask\b/i.test(text)))&&!support.test(text)&&
    !/(?:每天都在|每天都要做什么|每周都会|常常|总是|我会|我们会|^我每天|^我们每天|^I (?:run|do|send)\b)/i.test(text);
  if(explicit||wantsManual||recurring){
    if(!explicit&&!wantsManual&&/(?:是什么|怎么样|怎么样的|有哪些|吗[?？]?$)/.test(text)&&!direct)return null;
    const mode=/脚本任务|用(?:一段)?(?:Python|JavaScript|JS)脚本/i.test(text)?'script':/插件任务|用(?:已授权的)?插件/.test(text)?'plugin':'auto';
    return {mode,recurring:!wantsManual&&(explicit||recurring)};
  }
  // Recover an explicit retry after an ordinary chat incorrectly declined a
  // scheduling request. Do not infer a new task from unrelated conversation.
  const retry=/^(?:(?:请|麻烦|帮我)\s*)?(?:继续尝试|继续试试|再试一次|再试试|重试|继续创建|继续设置|try again)[。！!\s]*$/i;
  const refusal=/(?:不能|无法|没法|没有|不支持|只能).{0,35}(?:创建|设置|添加|管理|调用|工具|任务)|(?:不能|无法|没有).{0,20}(?:任务|工具)/i;
  if(retry.test(text)&&previous?.purpose==='chat'&&previous.status==='complete'&&refusal.test(previous.reply??'')){
    const recovered=detectChatTaskIntent(previous.prompt);
    if(recovered)return recovered;
  }
  const mode=taskPlanMode(previous?.purpose);
  if(!mode||previous.status!=='complete'||!readTaskClarification(previous.reply)||text.length>300)return null;
  const timingAnswer=/^(?:(?:就|改成|设为|设成|定在|时间是|时间|在|按)\s*)?(?:每天|每周|每月|每隔|工作日|周[一二三四五六日天]|星期[一二三四五六日天]|今天|明天|上午|下午|早上|晚上|中午|凌晨|\d{1,2}[:：]\d{2}|\d{1,2}\s*[点时]|cron\s*[:：])/i;
  const detailAnswer=/^(?:用|使用|选|改用|只用|输入|参数|输出|来源|处理|整理|检查|汇总|生成|导出|备份|统计|同步|Python\b|JavaScript\b|JS\b|插件\b|脚本\b)/i;
  if(timingAnswer.test(text)||detailAnswer.test(text)||manual.test(text))
    return {mode,recurring:taskPlanIsRecurring(previous.purpose)&&!manual.test(text)};
  return null;
}
