import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from "astro";
import { trademarkNotice } from "../../trademarks";
import { publicGuides } from "../../guides";

export const getStaticPaths = (async () =>
  (await publicGuides()).map(({ id, data, body }) => ({
    params: { guide: id },
    props: { title: data.title, body },
  }))
) satisfies GetStaticPaths;

export const GET: APIRoute<InferGetStaticPropsType<typeof getStaticPaths>> = ({ site, params, props }) => {
  const url = new URL(`/${params.guide}/`, site);
  if (!props.body) throw new Error(`Missing Markdown for ${url}`);
  const body = props.body.trim();
  return new Response(`# ${props.title}\n\n[Read on Enmesh](${url})\n\n${body}\n\n---\n\n${trademarkNotice}\n`, {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
};
