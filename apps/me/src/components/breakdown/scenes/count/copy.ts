import type { BreakdownView } from "@/lib/breakdown/view";
import { formatDate, plural } from "../../motion";

/** The line under the headline, in three parts: the middle one is the loud one. */
export interface Lede {
  lead: string;
  loud: string;
  tail: string;
}

export interface Fact {
  /** The number it counts up to, when it is one. */
  value: number | null;
  /** What it reads once it has ("Year 5" when it isn't a bare number). */
  text: string;
  label: string;
}

const SMALL = ["Zero", "One", "Two", "Three"];

const said = (count: number) => SMALL[count] ?? count.toLocaleString("en-US");

/** What his count comes to, said the way his year deserves. */
export function ledeOf(data: BreakdownView): Lede {
  const { totals } = data;
  const n = totals.posts;
  const mornings = totals.activeDays;

  if (n === 1) {
    return {
      lead: data.isFirstYear
        ? "Welcome to the gloom. "
        : "One morning you beat the fartsack. ",
      loud: "Every streak starts with one.",
      tail: "",
    };
  }
  if (n <= 3 && data.isFirstYear) {
    return {
      lead: "Welcome to the gloom. Every streak starts with one, and ",
      loud: `you've got ${said(n).toLowerCase()}`,
      tail: ".",
    };
  }
  if (n <= 3) {
    return {
      lead: "",
      loud: `${said(mornings)} ${mornings === 1 ? "morning" : "mornings"}`,
      tail: " you beat the fartsack. Every streak starts with one.",
    };
  }
  const loud = plural(mornings, "morning");
  if (data.isFirstYear) {
    return {
      lead: "That's ",
      loud,
      tail: " you beat the fartsack in your first year. Not bad for an FNG.",
    };
  }
  if (totals.doubleDays > 0) {
    const seconds = said(totals.doubleDays).toLowerCase();
    return {
      lead: "That's ",
      loud,
      tail: ` you beat the fartsack, and ${seconds} you went back for seconds.`,
    };
  }
  return { lead: "That's ", loud, tail: " you beat the fartsack." };
}

/**
 * The two things said under the lede: the hours his posts came to, which
 * count up, and beside them where the year sits in all his time for a man
 * who has been at it a while, or how it began for a new one. Either is left
 * out when there is nothing true to say, so the row can be one fact or none.
 */
export function factsOf(data: BreakdownView): Fact[] {
  const { totals } = data;
  const number = (value: number, label: string): Fact => ({
    value,
    text: value.toLocaleString("en-US"),
    label,
  });
  const facts: Fact[] = [];

  // (a short one alone can round to no hours at all)
  if (totals.hours >= 1) {
    facts.push(
      number(
        totals.hours,
        `${totals.hours === 1 ? "hour" : "hours"} in the gloom`,
      ),
    );
  }

  if (!data.isFirstYear && data.allTimePosts > totals.posts) {
    facts.push(number(data.allTimePosts, "posts all time"));
  } else if (data.isFirstYear && data.firstPostEver && totals.posts > 1) {
    facts.push({
      value: null,
      text: formatDate(data.firstPostEver),
      label: "your first post",
    });
  } else if (totals.paxMet > 0) {
    // (a man with one post has its date in the legend already)
    facts.push(number(totals.paxMet, "PAX beside you"));
  }
  return facts;
}
