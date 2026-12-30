import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import PortalReadingAssessments from "./PortalReadingAssessments";

const getReadingAssessments = vi.hoisted(() => vi.fn());
vi.mock("../services/api", () => ({ portal: { getReadingAssessments } }));
vi.mock("../components/PortalLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function delayNextResponse() {
  let finish!: (data: ReturnType<typeof results>) => void;
  getReadingAssessments.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  return finish;
}

function results(total: number) {
  return {
    assessments: [],
    stats: { totalAssessments: total, averageWcpm: 0, averageAccuracy: 0, studentsAssessed: 0 },
    pagination: { page: 1, totalPages: 1, total, limit: 20 },
  };
}

beforeEach(async () => {
  getReadingAssessments.mockReset().mockResolvedValue(results(0));
  render(<MemoryRouter><PortalReadingAssessments /></MemoryRouter>);
  await screen.findByText("No Assessments Found");
});

it("names each filter independently of its selected option", () => {
  for (const name of ["Language", "Grade", "Passage type"]) {
    expect(screen.getByRole("combobox", { name })).toBeInTheDocument();
  }
});

it("keeps keyboard focus on the filter while refreshing and after loading", async () => {
  const [language] = screen.getAllByRole("combobox");
  const finish = delayNextResponse();
  language.focus();
  fireEvent.change(language, { target: { value: "ur" } });
  expect(language).toHaveFocus();
  await act(async () => finish(results(0)));
  expect(language).toHaveFocus();
  expect(language).toHaveValue("ur");
});

it("ignores a slow response when the teacher has already narrowed the grade", async () => {
  const [language, grade] = screen.getAllByRole("combobox");
  const finish = delayNextResponse();
  fireEvent.change(language, { target: { value: "ur" } });
  fireEvent.change(grade, { target: { value: "0" } });
  await screen.findByText("No Assessments Found");
  expect(getReadingAssessments).toHaveBeenLastCalledWith(1, 20, "ur", 0, undefined);
  await act(async () => finish(results(17)));
  expect(screen.queryByText("17")).not.toBeInTheDocument();
});
