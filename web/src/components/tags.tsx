import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

export function Tags({ tags }: { tags: string[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {tags.map((tag) => (
        <Badge key={tag} variant="secondary">
          {tag}
        </Badge>
      ))}
    </div>
  )
}

export function TagFilter({
  tags,
  selected,
  select,
}: {
  tags: string[]
  selected: string
  select: (tag: string) => void
}) {
  const unique = [...new Set(tags)].sort()
  if (!unique.length) return null
  return (
    <div
      role="group"
      aria-label="Filter by tag"
      className="flex flex-wrap gap-2"
    >
      {["", ...unique].map((tag) => (
        <Button
          key={tag}
          size="sm"
          variant={selected === tag ? "default" : "outline"}
          aria-pressed={selected === tag}
          onClick={() => select(tag)}
        >
          {tag || "All"}
        </Button>
      ))}
    </div>
  )
}
