import Link from "next/link";
import { client } from "@/lib/sanity";

interface Post {
  _id: string;
  title: string;
  slug: { current: string };
  publishedAt: string | null;
  excerpt: string | null;
}

const categoryColors: Record<string, string> = {
  Budgeting: "bg-emerald-100 text-emerald-700",
  Investing: "bg-blue-100 text-blue-700",
  "Debt Payoff": "bg-red-100 text-red-700",
  Retirement: "bg-purple-100 text-purple-700",
  Credit: "bg-amber-100 text-amber-700",
};

async function getPosts(): Promise<Post[]> {
  return client.fetch(
    `*[_type == "post"] | order(publishedAt desc) {
      _id,
      title,
      slug,
      publishedAt,
      excerpt
    }`,
    {},
    { next: { revalidate: 60 } }
  );
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export default async function Blog() {
  const posts = await getPosts();

  return (
    <>
      <section className="bg-slate-900 text-white py-16 lg:py-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <span className="inline-block text-emerald-400 font-semibold text-sm uppercase tracking-wider mb-3">
            Blog
          </span>
          <h1 className="text-4xl lg:text-5xl font-extrabold mb-3">
            Free Financial Guidance
          </h1>
          <p className="text-slate-300 text-lg max-w-2xl">
            Practical money advice for middle-income families — no jargon, no
            gatekeeping, just clear steps you can take today.
          </p>
        </div>
      </section>

      <section className="py-16 lg:py-24 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {posts.length === 0 ? (
            <div className="text-center py-24">
              <p className="text-slate-400 text-lg mb-2">No posts yet.</p>
              <p className="text-slate-400 text-sm">
                Add your first post in{" "}
                <Link
                  href="/studio"
                  className="text-emerald-600 hover:underline"
                >
                  Sanity Studio
                </Link>
                .
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {posts.map(({ _id, title, slug, publishedAt, excerpt }) => (
                <Link
                  key={_id}
                  href={`/blog/${slug.current}`}
                  className="group block bg-slate-50 rounded-2xl p-6 hover:shadow-md transition-shadow"
                >
                  <div className="text-xs text-slate-400 mb-3">
                    {publishedAt ? formatDate(publishedAt) : "Draft"}
                  </div>
                  <h2 className="font-bold text-slate-900 mb-2 group-hover:text-emerald-700 transition-colors leading-snug">
                    {title}
                  </h2>
                  {excerpt && (
                    <p className="text-sm text-slate-600 leading-relaxed line-clamp-3">
                      {excerpt}
                    </p>
                  )}
                </Link>
              ))}
            </div>
          )}

          <div className="mt-16 bg-emerald-50 rounded-2xl p-8 text-center">
            <h3 className="text-2xl font-bold text-slate-900 mb-2">
              Never Miss a Post
            </h3>
            <p className="text-slate-600 mb-5">
              Join 5,000+ families getting weekly financial tips in their inbox.
            </p>
            <a
              href="#"
              className="inline-block bg-emerald-600 text-white px-6 py-3 rounded-xl font-semibold hover:bg-emerald-700 transition-colors"
            >
              Subscribe to the Newsletter
            </a>
          </div>
        </div>
      </section>
    </>
  );
}
