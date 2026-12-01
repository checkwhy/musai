/** @typedef {(url: string, init: { method: string, headers: Record<string, string>, body?: string })
 * => Promise<Response>} Fetcher */

/** The hidden lines a section of musai's one comment opens with, in the order it shows them. */
export const SECTIONS = ["<!-- musai pr claims -->", "<!-- musai truth diff -->"];

/** Each section a comment holds, by the hidden line it opens with.
 * @param {string} body @returns {Map<string, string>} */
export function sectionsOf(body) {
  /** @type {Map<string, string>} */
  const sections = new Map();
  /** @type {string | undefined} */
  let open;
  for (const line of body.split("\n")) {
    if (SECTIONS.includes(line.trim())) {
      open = line.trim();
      sections.set(open, `${line}\n`);
    } else if (open !== undefined) {
      sections.set(open, `${sections.get(open)}${line}\n`);
    }
  }
  return new Map([...sections].map(([marker, text]) => [marker, `${text.replace(/\n+$/, "")}\n`]));
}

/** The comment with one section set, opened by its hidden line, the others kept in their order.
 * @param {string} existing @param {string} section */
export function withSection(existing, section) {
  const marker = section.split("\n", 1)[0]?.trim() ?? "";
  if (!SECTIONS.includes(marker)) {
    throw new Error(`a comment section opens with one of ${SECTIONS.join(", ")}`);
  }
  const sections = sectionsOf(existing);
  sections.set(marker, `${section.replace(/\n+$/, "")}\n`);
  return SECTIONS.filter((each) => sections.has(each))
    .map((each) => sections.get(each))
    .join("\n");
}

/** @param {{ token: string }} api */
function headersOf(api) {
  return {
    authorization: `Bearer ${api.token}`,
    accept: "application/vnd.github+json",
    "content-type": "application/json",
  };
}

/** Sets one section of the pull request's musai comment, or posts the comment where none is; a
 * refusal names the status alone, since a body may echo the request and its token.
 * @param {string} section @param {{ token: string, repository: string, apiUrl: string, issue: string }} api
 * @param {Fetcher} fetcher @returns {Promise<string>} */
export async function upsertComment(section, api, fetcher = fetch) {
  const issue = `${api.apiUrl}/repos/${api.repository}/issues/${api.issue}/comments`;
  /** @param {Response} response @param {string} doing */
  const refused = (response, doing) => {
    if (!response.ok) {
      throw new Error(`${doing} the musai comment was refused with ${response.status}`);
    }
  };
  for (let page = 1; ; page += 1) {
    const listed = await fetcher(`${issue}?per_page=100&page=${page}`, { method: "GET", headers: headersOf(api) });
    refused(listed, "finding");
    const comments = /** @type {{ id: number, body?: string }[]} */ (await listed.json());
    const ours = comments.find((comment) => sectionsOf(comment.body ?? "").size > 0);
    if (ours !== undefined) {
      const edited = await fetcher(`${api.apiUrl}/repos/${api.repository}/issues/comments/${ours.id}`, {
        method: "PATCH",
        headers: headersOf(api),
        body: JSON.stringify({ body: withSection(ours.body ?? "", section) }),
      });
      refused(edited, "editing");
      return "edited";
    }
    if (comments.length < 100) {
      break;
    }
  }
  const posted = await fetcher(issue, {
    method: "POST",
    headers: headersOf(api),
    body: JSON.stringify({ body: withSection("", section) }),
  });
  refused(posted, "posting");
  return "posted";
}
