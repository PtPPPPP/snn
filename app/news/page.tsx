import type { Metadata } from 'next';
import NewsBoard from './news-board';

export const metadata: Metadata = {
  title: '科技资讯｜SNN',
  description: '面向 SNN 社团同学的 AI、机器人、芯片与开发工具精选科技资讯。',
};

export default function NewsPage() {
  return <NewsBoard />;
}
