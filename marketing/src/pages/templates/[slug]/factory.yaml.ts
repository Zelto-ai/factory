import type { APIRoute } from "astro";
import { templates } from "../../../lib/templates";

export const getStaticPaths = () =>
  templates.map(({ slug, yaml }) => ({ params: { slug }, props: { yaml } }));

export const GET: APIRoute = ({ props }) =>
  new Response(props.yaml, {
    headers: { "Content-Type": "application/yaml; charset=utf-8" },
  });
