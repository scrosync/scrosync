import {
  ArrowUpRight, Ban, RotateCcw, Bookmark, BookmarkPlus, CalendarDays, ChartColumn, Check, ChevronDown, ChevronLeft,
  ChevronRight, ChevronUp, Circle, CircleCheck, CircleUser, Clapperboard, Clock, CloudOff, Download, Ellipsis, ExternalLink,
  CreditCard, EyeOff, FileDown, FileUp, Film, History, House, Inbox, Info, KeyRound, LayoutGrid, Library, Link, List, ListVideo,
  LockKeyhole, Mail, MonitorPlay, Pencil, Play, Plug, PlugZap, Plus, Popcorn, RefreshCw, Rows3, Search, Server,
  Settings, Share, ShieldCheck, SlidersHorizontal, Smartphone, Sparkles, Star, Stethoscope, Trash2, TriangleAlert, Tv,
  Upload, User, Users, WifiOff, X,
  type LucideIcon,
} from 'lucide-react-native';
import { useTheme } from './theme';

// Explicit map so only these icons are bundled. Names match design/figcraft/assets/icons (Lucide kebab-case).
const ICONS = {
  'arrow-up-right': ArrowUpRight, ban: Ban, bookmark: Bookmark, 'bookmark-plus': BookmarkPlus, 'calendar-days': CalendarDays,
  'chart-column': ChartColumn, check: Check, 'chevron-down': ChevronDown, 'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight, 'chevron-up': ChevronUp, circle: Circle, 'rotate-ccw': RotateCcw, 'circle-check': CircleCheck,
  'circle-user': CircleUser, clapperboard: Clapperboard, clock: Clock, 'cloud-off': CloudOff, 'credit-card': CreditCard, download: Download,
  ellipsis: Ellipsis, 'external-link': ExternalLink, 'eye-off': EyeOff, 'file-down': FileDown, 'file-up': FileUp,
  film: Film, history: History, house: House, inbox: Inbox, info: Info, 'key-round': KeyRound, 'layout-grid': LayoutGrid,
  library: Library, link: Link, list: List, 'list-video': ListVideo, 'lock-keyhole': LockKeyhole, mail: Mail,
  'monitor-play': MonitorPlay, pencil: Pencil, play: Play, plug: Plug, 'plug-zap': PlugZap, plus: Plus, popcorn: Popcorn,
  'refresh-cw': RefreshCw, 'rows-3': Rows3, search: Search, server: Server, settings: Settings, share: Share,
  'shield-check': ShieldCheck, 'sliders-horizontal': SlidersHorizontal, smartphone: Smartphone, sparkles: Sparkles,
  star: Star, stethoscope: Stethoscope, 'trash-2': Trash2, 'triangle-alert': TriangleAlert, tv: Tv, upload: Upload,
  user: User, users: Users, 'wifi-off': WifiOff, x: X,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 22, color, strokeWidth = 2, fill }: {
  name: IconName; size?: number; color?: string; strokeWidth?: number; fill?: boolean;
}) {
  const t = useTheme();
  const C = ICONS[name];
  const c = color ?? t.text;
  return <C size={size} color={c} strokeWidth={strokeWidth} fill={fill ? c : 'none'} accessibilityElementsHidden importantForAccessibility="no" />;
}
