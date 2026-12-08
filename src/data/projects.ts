// 在这里添加真实作品。没有作品时，作品页会显示友好的空状态。
export interface Project {
  title: string;
  description: string;
  tags: string[];
  url?: string;
  status?: string;
}

export const projects: Project[] = [];
