/** Capture assumptions that send a pull to human review, with the sentence shown beside each. */
export const reviewHints: Record<string, string> = {
  user_selected_section_boundary: 'Check the selected start and end against the source headings.',
  visual_section_boundary:
    'Claude pointed to where this section starts and ends on a screenshot of the page. The text was read from the page. Check the start and end against the source headings.',
  multiple_heading_candidates:
    'More than one heading on the page matched this section. Check that the right one was captured.',
  out_of_order_heading:
    'A numbered heading inside this section is out of sequence. Check where the section ends.',
  interactive_text_kept:
    'Text printed inside a clickable control was kept. Check it against the source.',
  end_without_numbered_headings:
    'The page prints no numbered sections under this heading, so the headings did not show where its text ends. Everything printed after the heading in the same part of the page was kept. Check where it ends against the source.',
  chapter_heading_only:
    'Only the heading of this chapter was found on the page, and it does not say the chapter is reserved. The rest may not have loaded, or may be printed where CodePull did not look. Compare with the source before using this pull.',
  page_not_fully_loaded:
    'CodePull scrolled through the page but could not confirm that all of it had loaded: the page kept loading, offered more behind a button, or the account window did not draw while it scrolled. Check that the section is complete.',
};
