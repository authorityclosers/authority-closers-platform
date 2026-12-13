import css from "../../ask-dipak/chat.module.css";
import { DsScope } from "../../ds/scope";

export function AskDipakVideoPreview() {
  return (
    <main data-ask-dipak-video-fixture="">
      <DsScope>
        <div className={css.scroll} style={{ paddingTop: 16 }}>
          <h1>Ask Dipak · OB03</h1>
          <p>
            Video is unavailable for this lesson until a new take is approved.
          </p>
        </div>
      </DsScope>
    </main>
  );
}
