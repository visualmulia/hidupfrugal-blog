import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';

function stripMarkdown(md: string): string {
	return md
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/[*_`~>|]/g, ' ')
		.replace(/\s*-{3,}\s*/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

export const GET: APIRoute = async () => {
	const posts = (await getCollection('blog')).sort(
		(a, b) => new Date(b.data.date).getTime() - new Date(a.data.date).getTime()
	);

	const articles = posts.map((post) => {
		const plainText = stripMarkdown(post.body || '');
		return {
			slug: post.slug,
			title: post.data.title,
			description: post.data.description || '',
			tags: post.data.tags || [],
			date: new Date(post.data.date).toISOString().slice(0, 10),
			excerpt: plainText.slice(0, 1150),
		};
	});

	return new Response(
		JSON.stringify({
			generatedAt: new Date().toISOString(),
			total: articles.length,
			articles,
		}),
		{
			status: 200,
			headers: {
				'Content-Type': 'application/json; charset=utf-8',
				'Cache-Control': 'public, max-age=300',
			},
		}
	);
};
