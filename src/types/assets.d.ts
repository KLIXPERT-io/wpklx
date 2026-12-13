/** Text imports (`import x from "./file.md" with { type: "text" }`) resolve to the file's contents. */
declare module "*.md" {
  const content: string;
  export default content;
}
