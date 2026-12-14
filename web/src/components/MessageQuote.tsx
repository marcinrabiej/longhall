import { Fragment } from 'react';
import { LinkedText } from './LinkedText';
import { Markdown } from './Markdown';
import type { MessageParts } from '../messageQuote';
import './MessageQuote.css';

/** 0.28.0: a message to approve (mail, Freshdesk reply) as a quote: the header lines, then the formatted text (single
 * line breaks stay: the panel's Markdown paragraphs are white-space: pre-line). */
export function MessageQuote({ msg, testId = 'msg-quote' }: { msg: MessageParts; testId?: string }) {
  return <blockquote className="msg-quote" data-testid={testId}>
    <dl className="msg-head">{msg.headers.map(([k, v], i) => <Fragment key={i}><dt>{k}</dt><dd><LinkedText text={v} /></dd></Fragment>)}</dl>
    <div className="msg-body"><Markdown text={msg.body} /></div>
  </blockquote>;
}
