import * as React from "react";

type DynamicOptions<P> = {
  loading?: () => React.ReactNode;
  ssr?: boolean;
  _p?: P;
};

export default function dynamic<P extends Record<string, unknown>>(
  loader: () => Promise<{ default: React.ComponentType<P> } | React.ComponentType<P>>,
  options?: DynamicOptions<P>,
): React.ComponentType<P> {
  const LazyComp = React.lazy(async () => {
    const mod = await loader();
    if ("default" in mod) {
      return { default: mod.default };
    }
    return { default: mod as React.ComponentType<P> };
  });

  return function DynamicWrapper(props: P) {
    const fallback = options?.loading ? options.loading() : null;
    return (
      <React.Suspense fallback={fallback}>
        <LazyComp {...props} />
      </React.Suspense>
    );
  };
}
