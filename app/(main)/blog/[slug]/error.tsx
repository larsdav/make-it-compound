"use client";

import Button from "@/components/ui/Button";
import Heading from "@/components/ui/Heading";

export default function BlogPostError({
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  return (
    <div className="bg-brand-cream min-h-[60vh] flex items-center justify-center px-4">
      <div className="text-center max-w-md">
        <div className="w-14 h-14 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center mx-auto mb-6">
          <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
        </div>
        <Heading level={3} as="h2" className="mb-2">
          Couldn&apos;t Load This Post
        </Heading>
        <p className="text-gray-600 text-sm mb-6 leading-relaxed">
          Something went wrong fetching this article. Try refreshing — or browse all posts.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Button onClick={reset} variant="accent" size="sm">
            Try Again
          </Button>
          <Button href="/blog" variant="secondary" size="sm">
            All posts
          </Button>
        </div>
      </div>
    </div>
  );
}
