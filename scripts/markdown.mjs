import MarkdownIt from 'markdown-it';

// Drive content may contain Markdown but never executable HTML.
export const markdown=new MarkdownIt({html:false});
markdown.renderer.rules.link_open=(tokens,index,options,env,renderer)=>{
  tokens[index].attrSet('target','_blank');
  tokens[index].attrSet('rel','noopener noreferrer');
  return renderer.renderToken(tokens,index,options);
};
