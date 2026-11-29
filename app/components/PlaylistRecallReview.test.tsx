import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { privateDataHeaders } from "../lib/clientCacheScope";
import { readRecallHistory } from "../lib/recallReview";
import { PlaylistRecallReview } from "./PlaylistRecallReview";

function playlist(id: string, name: string) {
  return {
    id,
    name,
    isRetired: false,
    songs: [{
      id,
      title: name + " song",
      audioUrl: "",
      segments: [{ id: `${id}-section`, order: 0, label: "1", lyricText: "Try to remember this whole line" }],
    }],
  };
}

beforeEach(() => localStorage.clear());

it("progressively reveals lyrics and saves explicit grades in the current account", async () => {
  const first = playlist("first", "First");
  const second = playlist("second", "Second");
  const archived = { id: "old", isRetired: true };
  const request = vi.fn(async (url: string) => Response.json(
    url === "/api/playlists" ? { playlists: [first, second, archived] } : url.endsWith("first") ? first : second,
    { headers: privateDataHeaders("alice") }
  ));
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Review Due" }));
  render(<PlaylistRecallReview userId="alice" request={request} />);

  expect(request).not.toHaveBeenCalled();
  open();
  await screen.findByRole("heading", { name: "First song" });
  expect(request).not.toHaveBeenCalledWith("/api/playlists/old", expect.anything());
  expect(screen.getByText("••• •• ••••••• •••• ••••")).toBeInTheDocument();
  expect(screen.queryByText("Try to remember this whole line")).not.toBeInTheDocument();
  const revealSlider = screen.getByRole("slider", { name: "Reveal lyrics" });
  expect(screen.getByRole("button", { name: "From memory" })).toBeInTheDocument();
  fireEvent.change(revealSlider, { target: { value: "1" } });
  expect(screen.getByText("T•• t• r••••••• t••• w•••• l•••")).toBeInTheDocument();
  fireEvent.change(revealSlider, { target: { value: "100" } });
  expect(screen.getByText("Try to remember this whole line")).toBeInTheDocument();
  expect(readRecallHistory("alice").size).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "From memory" }));

  expect(screen.getByRole("heading", { name: "Second song" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "From memory" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(screen.getByText("Session complete. 1 review saved.")).toBeInTheDocument();
  expect([...readRecallHistory("alice").keys()]).toEqual(["first-section"]);
  expect(readRecallHistory("bob").size).toBe(0);

  fireEvent.click(screen.getByRole("button", { name: "Review more" }));
  expect(await screen.findByRole("heading", { name: "Second song" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "First song" })).not.toBeInTheDocument();
});

it("rejects a playlist response scoped to a different account", async () => {
  const request = vi.fn(async () => Response.json(
    { playlists: [playlist("private", "Private")] },
    { headers: privateDataHeaders("bob") }
  ));
  render(<PlaylistRecallReview userId="alice" request={request} />);
  fireEvent.click(screen.getByRole("button", { name: "Review Due" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load");
  expect(request).toHaveBeenCalledTimes(1);
});
