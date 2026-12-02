import { Icon } from "@bixlab/mtone";
import {
  BookOpen,
  BookText,
  CalendarDays,
  ChartColumn,
  Compass,
  FileBadge,
  FileText,
  FolderKanban,
  Library,
  ListTodo,
  Users,
} from "lucide-react";

export const navigationRoutes = {
  tasks: { label: "任务", href: "/tasks", icon: <Icon icon={ListTodo} /> },
  meetings: { label: "组会", href: "/meetings", icon: <Icon icon={CalendarDays} /> },
  meetingStats: { label: "汇报统计", href: "/meeting-stats", icon: <Icon icon={ChartColumn} /> },
  wiki: { label: "团队 Wiki", href: "/wiki", icon: <Icon icon={BookOpen} /> },
  publications: { label: "论文台账", href: "/publications", icon: <Icon icon={FileText} /> },
  books: { label: "著作台账", href: "/books", icon: <Icon icon={BookText} /> },
  projects: { label: "项目台账", href: "/projects", icon: <Icon icon={FolderKanban} /> },
  venues: { label: "发表载体", href: "/venues", icon: <Icon icon={Library} /> },
  evidence: { label: "个人科研佐证", href: "/evidence", icon: <Icon icon={FileBadge} /> },
  people: { label: "成员名册", href: "/people", icon: <Icon icon={Users} /> },
  directions: { label: "研究方向", href: "/directions", icon: <Icon icon={Compass} /> },
};
