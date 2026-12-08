import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { siteConfig } from '../config';
import { getPosts } from '../lib/posts';
import { postUrl } from '../lib/urls';

export async function GET(context: APIContext) {
  return rss({
    title: siteConfig.title,
    description: siteConfig.description,
    site: context.site!,
    items: (await getPosts()).map(post => ({
      title: post.data.title,
      description: post.data.description,
      pubDate: post.data.pubDate,
      link: postUrl(post.id),
      categories: post.data.tags,
    })),
    customData: '<language>zh-CN</language>',
  });
}
