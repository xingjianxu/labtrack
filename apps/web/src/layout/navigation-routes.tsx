import { Icon } from "@bixlab/mtone";
import {
  BookOpen,
  BookText,
  CalendarCheck,
  CalendarDays,
  ChartColumn,
  ClipboardCheck,
  ClipboardList,
  Compass,
  DatabaseBackup,
  FileBadge,
  FileText,
  FolderKanban,
  GraduationCap,
  House,
  Library,
  ListTodo,
  MessagesSquare,
  NotebookPen,
  ScrollText,
  Target,
  Users,
} from "lucide-react";

export const personalHome = { label: "个人主页", icon: <Icon icon={House} /> };

export function personalHomeRoute(personId: string) {
  return { ...personalHome, href: `/people/${personId}/achievements` };
}

export const navigationRoutes = {
  research: { label: "科研工作台", href: "/research", icon: <Icon icon={ClipboardList} /> },
  myResearch: { label: "我的科研", href: "/my-research", icon: <Icon icon={ClipboardList} /> },
  topics: { label: "研究课题", href: "/topics", icon: <Icon icon={Target} /> },
  tasks: { label: "任务", href: "/tasks", icon: <Icon icon={ListTodo} /> },
  planning: { label: "周计划", href: "/planning", icon: <Icon icon={CalendarCheck} /> },
  journals: { label: "实验日志", href: "/journals", icon: <Icon icon={NotebookPen} /> },
  reports: { label: "周报", href: "/reports", icon: <Icon icon={ClipboardCheck} /> },
  guidance: { label: "指导", href: "/guidance", icon: <Icon icon={MessagesSquare} /> },
  meetings: { label: "组会", href: "/meetings", icon: <Icon icon={CalendarDays} /> },
  meetingStats: { label: "汇报统计", href: "/meeting-stats", icon: <Icon icon={ChartColumn} /> },
  wiki: { label: "团队 Wiki", href: "/wiki", icon: <Icon icon={BookOpen} /> },
  publications: { label: "论文台账", href: "/publications", icon: <Icon icon={FileText} /> },
  books: { label: "著作台账", href: "/books", icon: <Icon icon={BookText} /> },
  projects: { label: "项目台账", href: "/projects", icon: <Icon icon={FolderKanban} /> },
  venues: { label: "发表刊物", href: "/venues", icon: <Icon icon={Library} /> },
  evidence: { label: "个人科研佐证", href: "/evidence", icon: <Icon icon={FileBadge} /> },
  students: { label: "学生名册", href: "/students", icon: <Icon icon={GraduationCap} /> },
  directions: { label: "研究方向", href: "/directions", icon: <Icon icon={Compass} /> },
  people: { label: "用户管理", href: "/people", icon: <Icon icon={Users} /> },
  audit: { label: "登录与操作日志", href: "/audit", icon: <Icon icon={ScrollText} /> },
  backups: { label: "备份与恢复", href: "/backups", icon: <Icon icon={DatabaseBackup} /> },
};
