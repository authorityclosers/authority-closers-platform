"use client";

import { ArrowRight, Moon, Sun } from "lucide-react";
import Link from "next/link";

import { useTheme } from "./lightbox/theme-provider";
import { BrandMark } from "./shell/brand-lockup";
import styles from "./landing-page.module.css";

const steps = [
  { title: "Upload", description: "Bring in a recorded sales call." },
  {
    title: "Review",
    description: "Get transcript-backed insights and key takeaways.",
  },
  { title: "Act", description: "Turn insights into a clearer next step." },
];

export function LandingPage() {
  const theme = useTheme();
  const dark = theme?.resolved === "dark";
  const themeLabel = dark ? "Switch to light mode" : "Switch to dark mode";

  return (
    <div className={styles.page} data-public-landing="">
      <a className={styles.skipLink} href="#main-content">
        Skip to content
      </a>
      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="Sales Xray home">
          <BrandMark markOnly />
          <span>Sales Xray</span>
        </Link>
        <a className={styles.howLink} href="#how-it-works">
          How it works
        </a>
        <nav className={styles.actions} aria-label="Main navigation">
          {theme && (
            <button
              type="button"
              className={styles.themeButton}
              aria-label={themeLabel}
              title={themeLabel}
              onClick={() => theme.setPreference(dark ? "light" : "dark")}
            >
              {dark ? (
                <Moon size={21} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <Sun size={21} strokeWidth={1.5} aria-hidden="true" />
              )}
            </button>
          )}
          <Link className={styles.signIn} href="/login">
            Sign in
          </Link>
        </nav>
      </header>

      <main id="main-content" className={styles.main}>
        <section className={styles.hero} aria-labelledby="home-heading">
          <div className={styles.intro}>
            <p className={styles.eyebrow}>
              A clearer view of every conversation
            </p>
            <h1 id="home-heading">
              Good calls.
              <br />
              <span>Better insights.</span>
            </h1>
            <p className={styles.description}>
              Understand what worked, what was missed, and what to do next.
            </p>
            <div className={styles.heroActions}>
              <Link className={styles.primaryButton} href="/analysis/new">
                Analyse a call{" "}
                <ArrowRight size={20} strokeWidth={1.7} aria-hidden="true" />
              </Link>
              <a className={styles.sampleLink} href="#sample-review">
                Explore a sample
              </a>
            </div>
          </div>

          <article
            id="sample-review"
            className={styles.sample}
            aria-label="Illustrative call review"
          >
            <div className={styles.sampleHeader}>
              <span>From a call</span>
              <span>Illustrative example</span>
            </div>
            <p className={styles.timestamp}>12:34</p>
            <blockquote className={styles.quote}>
              “We like the solution.
              <br className={styles.quoteBreak} /> The rollout is our concern.”
            </blockquote>
            <div className={styles.observation}>
              <h2>What this tells you</h2>
              <p>The remaining question is implementation, not interest.</p>
            </div>
            <div className={styles.nextQuestion}>
              <h2>A useful next question</h2>
              <p>
                “What would make the rollout feel manageable for your team?”
              </p>
            </div>
          </article>
        </section>

        <section
          id="how-it-works"
          className={styles.howSection}
          aria-labelledby="how-heading"
        >
          <h2 id="how-heading">Clarity, in three steps.</h2>
          <ol className={styles.steps}>
            {steps.map((step, index) => (
              <li key={step.title}>
                <span className={styles.stepNumber} aria-hidden="true">
                  {index + 1}
                </span>
                <div>
                  <h3>{step.title}</h3>
                  <p>{step.description}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
        <p className={styles.closing}>
          Your next call starts with a better understanding of this one.
        </p>
      </main>
    </div>
  );
}
