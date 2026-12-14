import { useMutation } from "@tanstack/react-query";
import { findLicenseDefinition, type LicenseDocument, type LicenseReview } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { api } from "../lib/api.js";

function summary(review: LicenseReview) {
  if (review.reason === "conflicting_terms") return "The terms conflict. Keep rights unverified until you resolve the conflict.";
  if (review.reason === "no_license_terms") return "The decision model found no clear license terms in these passages.";
  if (review.usageRights === "unverified") return "The evidence is unclear. Review the original document.";
  if (review.reason === "commercial_requires_confirmation") return "Possible commercial grant. Confirm that it covers this model and your membership before you save.";
  return review.usageRights === "personal_only" ? "Suggested restriction: Personal use only." : "Possible third-party exclusive rights.";
}

function ReviewResult({ review }: { review: LicenseReview }) {
  const byExcerpt = new Map<string, string[]>();
  for (const { claim, excerpt } of review.evidence) {
    byExcerpt.set(excerpt, [...(byExcerpt.get(excerpt) ?? []), claim]);
  }
  return (
    <div className="space-y-2" aria-live="polite">
      <p className="font-medium">{summary(review)}</p>
      <p className="font-mono text-muted-foreground">{review.document.path}</p>
      {review.licenseSpdx !== "UNKNOWN" && <p>{findLicenseDefinition(review.licenseSpdx)?.label}</p>}
      {review.licenseExpiresAt && <p>Possible expiration date: {review.licenseExpiresAt}</p>}
      {review.licenseGrantUrl && <p>Terms URL: {review.licenseGrantUrl}</p>}
      {[...byExcerpt].map(([excerpt, claims]) => (
        <div key={excerpt}>
          <p className="font-medium">{claims.join(" · ")}</p>
          <blockquote className="mt-1 whitespace-pre-wrap border-l-2 border-primary pl-3 text-muted-foreground">{excerpt}</blockquote>
        </div>
      ))}
      <p>Nothing changed. Review the original terms before you edit the fields below.</p>
    </div>
  );
}

export function LicenseReviewPanel({ documents }: { documents: LicenseDocument[] }) {
  const review = useMutation({ mutationFn: api.reviewLicense });
  return (
    <section aria-label="License review" className="min-w-0 space-y-3 rounded-lg border border-border p-3 text-xs leading-relaxed [overflow-wrap:anywhere]">
      <p>Choose a document to send passages, dates, and links to TypeSafe. Hub saves the request and answers.</p>
      {documents.map(doc => (
        <div key={doc.id} className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 font-mono text-muted-foreground">{doc.path}</span>
          <Button type="button" size="sm" variant="outline" disabled={review.isPending}
            aria-label={`Review license terms in ${doc.path}`} onClick={() => review.mutate(doc.id)}>
            {review.isPending && review.variables === doc.id ? "Reviewing…" : "Review license terms"}
          </Button>
        </div>
      ))}
      {review.error && <p role="alert" className="text-destructive">{review.error.message}</p>}
      {review.data && documents.some(doc => doc.id === review.data.document.id) && <ReviewResult review={review.data} />}
    </section>
  );
}
