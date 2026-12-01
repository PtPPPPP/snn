"use client";

import type { ReactNode } from 'react';
import Link from 'next/link';
import s from '../reading.module.css';

type ArchiveSlots = {
  fitExplore: ReactNode;
  fitUpdate: ReactNode;
  neuron: ReactNode;
  perceptron: ReactNode;
  xorLimit: ReactNode;
  layers: ReactNode;
  activation: ReactNode;
  hiddenSpace: ReactNode;
  loss: ReactNode;
  backprop: ReactNode;
};

export default function ArchiveArticle({
  fitExplore,
  fitUpdate,
  neuron,
  perceptron,
  xorLimit,
  layers,
  activation,
  hiddenSpace,
  loss,
  backprop,
}: ArchiveSlots){return <main className={s.reading} data-foundations-article>
 <header className={s.articleHeader}><div className={s.breadcrumb}><Link href="/#learning-lab">学习实验室</Link><span>/</span>神经网络基础</div><h1>一个判断，怎样学会。</h1><p>把一个输入送进神经元，看它怎样变成公式里的数、图上的点，再沿着误差找到下一步。</p><small>每个互动块都有自己的图和参数，只影响当前这一段。页面正常滚动，刷新恢复固定初始状态。</small></header>
 <nav className={s.contents} aria-label="文章目录"><a href="#fit">神经元与直线</a><a href="#fit-update">误差与更新</a><a href="#neuron">转向分类</a><a href="#perceptron">学着纠错</a><a href="#xor-limit">直线的局限</a><a href="#layers">增加一层</a><a href="#activation">非线性</a><a href="#loss">衡量误差</a><a href="#backprop">更新参数</a></nav>
 <article>
  <section id="fit" className={s.chapter}><span className={s.chapterIndex}>01 / 从三个可以算清的记录开始</span><h2>一个神经元，为什么能画成一条线？</h2><p>先解决一个数值预测问题：我们有三组特意选得容易计算的记录，(x, y) 分别是 (0, 1)、(1, 3)、(2, 5)。输入 x，想预测对应的数值 y。真实记录不一定像这三点一样，恰好落在一条直线上。</p><p>最简单的线性单元只有两个参数：输入先乘权重 w，再加偏置 b，直接输出预测 ŷ。初始 w = 1、b = 1，送入 x = 2，就得到 ŷ = 1 × 2 + 1 = 3。真实值是 5，它只在预测之后用来比较，不是神经元的输入。</p><p>换一个 x，再算一次，就得到另一个预测点。<strong>把许多 x 送进同一个神经元，得到的整组预测就是那条直线。</strong>图中横轴是输入 x，纵轴是真实数值 y 或预测 ŷ；实心点是真实记录，空心点是计算结果。</p>{fitExplore}<p>改 w，改变的是输入每增加 1 时，预测增加多少；改 b，改变的是 x = 0 时的预测。它们不是两种随意的拖动效果，而是公式 ŷ = wx + b 在图上的同一件事。</p><p>误差约定为 e = ŷ − y。先平方，高估和低估就不会互相抵消，大偏差也更重。单点损失取 ℓ = e²/2，再对三个点取平均得到 L，称为半均方误差。额外的 1/2 只为后面求导简洁。</p><p className={s.nextQuestion}>找到了一个能拟合的规则。但如果数据多了，怎样知道下一小步该往哪里改？</p></section>
  <section id="fit-update" className={s.chapter}><span className={s.chapterIndex}>02 / 让误差告诉参数怎么走</span><h2>误差怎样沿着同一条计算路径，返回权重？</h2><p>下面从 w = 1、b = 1 重新开始。把 w 改一小点，每个预测会跟着改变 x 倍那么多；再经过平方损失，这个点对 w 的变化率就是 e × x。改 b 时，每个预测都跟着改变同样多，因此变化率是 e。平均损失的变化率，也取三个点的平均。</p><p className={s.formula}>∂L/∂w = [(0 × 0) + (−1 × 1) + (−2 × 2)] / 3 = −5/3<br/>∂L/∂b = [0 + (−1) + (−2)] / 3 = −1</p><p>这两个变化率组成梯度。负值的意思是：在当前位置附近，参数增大一点，损失会下降。更新时减去“学习率 × 梯度”；减掉负数，参数会增大。先猜一下，这一步之后哪个点还可能变差？</p>{fitUpdate}<p>第一次更新把 w 变成 1.5、b 变成 1.3，平均损失从约 0.8333 降到 0.1033。可是 x = 0 的预测从正确的 1 变成了 1.3。<strong>我们优化的是三个点的整体平均，不是保证每一个点每次都变好。</strong></p><p>梯度只告诉当前位置附近的变化方向。步长过大仍可能使损失上升；这也解释了为什么“方向正确”和“走得合适”是两回事。</p><p className={s.nextQuestion}>直线能预测一个数。接下来换一个问题：如果要回答的是“属于哪一类”呢？</p></section>

  <section id="neuron" className={s.chapter}><span className={s.chapterIndex}>03 / 一个简单问题</span><h2>能用两个坐标，判断一个点的类别吗？</h2><p>刚才横轴是输入 x，纵轴是要预测的数值 y。现在每个点有两个输入 x₁、x₂；分类图的两条轴都是输入，真实类别用点的颜色和形状表示。先算分数，再经过阈值得到类别。分数为 0 的线是两类分界，<strong>不是刚才预测数值的拟合线</strong>。</p><p>先看两组可以用直线分开的点。一个人工神经元把输入乘上各自的权重，再加上偏置：z = w₁x₁ + w₂x₂ + b。这里规定，z ≥ 0 输出类别 1，否则输出类别 0。</p>{neuron}<p>权重改变各个输入的影响，偏置整体移动判断的阈值。点的颜色和形状表示真实类别；背景表示模型现在怎样分，两者可以不一致。</p><p className={s.nextQuestion}>如果每次分错都要手动试参数，能不能让它自己修正？</p></section>
  <section id="perceptron" className={s.chapter}><span className={s.chapterIndex}>04 / 给方法加一条学习规则</span><h2>分错一个点，就修正一次。</h2><p>感知机可以找到一个错分样本，按真实类别与预测类别之差调整权重和偏置。下面是一个独立的新实验，从相同的固定参数开始。</p>{perceptron}<p className={s.formula}>wᵢ 新 = wᵢ 旧 + η × (y − ŷ) × xᵢ<br/>b新 = b旧 + η × (y − ŷ)</p><p>这套规则能处理这里的线性可分数据。它基于硬阈值和错分修正，不是后面可微网络的反向传播。</p><p className={s.nextQuestion}>方法有效。但如果同一类分布在相对的两个角呢？</p></section>
  <section id="xor-limit" className={s.chapter}><span className={s.chapterIndex}>05 / 新问题暴露局限</span><h2>这一次，一条直线不够用了。</h2><p>把数据换成 XOR：相对的两个角属于同一类。初始直线能分对其中三组；继续拖动权重或偏置，会改变哪些点分错，却无法把这些原始二维点全部分对。</p>{xorLimit}<p>这里的结论是“一条直线无法全部分对”，不是“准确率最多 50%”。更好的更新规则也不能突破这个模型本身的表达限制。</p><p className={s.nextQuestion}>那么，先加一层计算，会不会有帮助？</p></section>
  <section id="layers" className={s.chapter}><span className={s.chapterIndex}>06 / 试一种更复杂的方法</span><h2>增加一层，为什么还可能是一条直线？</h2><p>让两个输入先经过四个隐藏单元，再交给输出。输出端现在先用 sigmoid 把加权和变成 0 到 1 的预测概率 p，再以 p ≥ 0.5 判为类别 1。p 是概率形式的预测，不是类别编号，也不保证校准。隐藏层先不加非线性：每个隐藏单元只做加权求和。下面每条连接都对应真实权重，所选单元的结果就在本段图旁边。</p>{layers}<p>两次仿射变换仍然可以合并成一次。即使最后经过 sigmoid，p = 0.5 的分类边界还是直线。关键不只是层数。</p><p className={s.nextQuestion}>需要让中间那一步，不再只是线性相加。</p></section>
  <section id="activation" className={s.chapter}><span className={s.chapterIndex}>07 / 让表示发生非线性变化</span><h2>在加权和后面，加入激活函数。</h2><p>tanh 把加权和非线性地变成 −1 到 1 之间的输出。这个独立实验保留同一组权重，只切换隐藏层的计算方式。曲线变复杂，来自真实计算，不能把它当成已经学会了分类。</p>{activation}<p className={s.formula}>h = tanh(Wx + b)<br/>p = sigmoid(v·h + b输出)</p><p>非线性让更复杂的分类边界成为可能。但“改变表示”究竟是什么意思？我们再用一个更小、能完整画出来的网络看看。</p><h3 className={s.subheading}>只给一个角点增加高度，会怎样？</h3><p>先缩小问题：只保留 XOR 的四个角点。换用 ReLU，它把负数变成 0，非负数原样保留。我们手工设置三个特征，把每个点的三个输出当作空间坐标；第三个特征只把右上角抬起来。</p>{hiddenSpace}<p>四个点分开了。更多位置也能分对吗？如果把真实类别扩展为“四个象限交替”，即 x ≥ 0.5 与 y ≥ 0.5 恰好只有一个成立时为类别 1，那么 (0.4, 0.4) 属于类别 0，却得到得分 0.8，被这个模型错分为类别 1。</p><p>这个手设例子只解决了四个角点，不能代替上面的 36 点任务。选择什么特征、怎样设参数，仍然是新问题。接下来用损失和训练寻找更合适的参数。</p><p className={s.nextQuestion}>“分对了多少”足够指导每个参数的变化吗？</p></section>
  <section id="loss" className={s.chapter}><span className={s.chapterIndex}>08 / 给错误一个可计算的尺度</span><h2>分对了，仍然可能有不同的损失。</h2><p>现在预测的是类别，换用分类的交叉熵，和前面拟合数值的半均方误差分开。先做一个受控比较：保持真实标签 y = 1，p = 0.6 和 p = 0.9 都预测为类别 1，但损失不同。</p><div className={s.lossComparison} aria-label="真实标签相同的概率对比"><div><span>真实 y = 1 · 预测 p = 0.6</span><strong>−ln(0.6) = {(-Math.log(.6)).toFixed(4)}</strong><span>预测类别 1，分对</span></div><div><span>真实 y = 1 · 预测 p = 0.9</span><strong>−ln(0.9) = {(-Math.log(.9)).toFixed(4)}</strong><span>同样分对，损失更小</span></div></div><p>这是独立的概率对比，不是下面随机初始网络恰好给出的两个预测。下面再把同一个公式用于网络的真实输出，逐点检查。</p>{loss}<p>当 y = 1，p = 0.6 的损失约为 0.511；p = 0.9 时约为 0.105。单个样本的损失与全体样本的平均损失，也要分清。</p><p className={s.nextQuestion}>现在有了损失，怎样知道每个参数该往哪边调？</p></section>
  <section id="backprop" className={s.chapter}><span className={s.chapterIndex}>09 / 从求导走到真正的更新</span><h2>先算梯度，再一起更新参数。</h2><p>还记得拟合线时的 e × x 吗？多层网络沿同一条路径，把每个局部变化率继续相乘，再对所有样本取平均。梯度为正，这次减小参数；梯度为负，这次增大参数。反向传播用链式法则算出损失对参数的梯度。梯度下降才真正修改参数。把两步分开，就能看见哪些数值已经改变，哪些还没有。</p>{backprop}<p>输出端对 z 的导数为 p−y，传回隐藏层时再乘输出权重与 tanh 的导数 1−h²。本段用全部 36 个样本的平均梯度，在同一份旧参数处求导，再同时更新 17 个参数。</p><p className={s.formula}>参数新值 = 参数旧值 − 学习率 × 平均梯度</p><p>一次更新不保证准确率立刻提高，任意大的学习率也不保证损失下降。这里用稳定的 logit 交叉熵；数值差分只用于检验导数，不是训练算法。</p><p className={s.nextQuestion}>简单问题 → 简单方法 → 解决 → 新问题 → 局限 → 新方法。后面更复杂的网络，也沿着这个思路来理解。</p></section>
 </article>
 <footer className={s.references}><details><summary>参考材料与实验边界</summary><p>图形、文字与实现独立编写。每段实验是独立的浏览器计算，不相互共享可变参数。固定合成数据不代表真实任务；训练集准确率不等于泛化能力，模型给出的 p 也不保证已经校准。</p><p>可训练的多层网络为 2→4→1，共 12 条权重连接、5 个偏置。三维示例另用手工设置的 2→3 特征变换。Xavier uniform 初始化，固定种子 12648430；复位只重置所在块。自动训练离开主要视野时暂停。滑块范围只是教学选择。</p><ul><li><a href="https://d2l.ai/chapter_linear-regression/linear-regression.html#loss-function" target="_blank" rel="noreferrer">D2L：半平方误差与线性回归</a></li><li><a href="https://mlu-explain.github.io/linear-regression/" target="_blank" rel="noreferrer">MLU Explain：回归的局部交互参考</a></li><li><a href="https://cs231n.github.io/optimization-2/#backprop" target="_blank" rel="noreferrer">CS231n：逐个运算的计算图</a></li><li><a href="https://www.youtube.com/watch?v=qx7hirqgfuU" target="_blank" rel="noreferrer">Welch Labs：空间变换的几何直觉（灵感来源）</a></li><li><a href="https://d2l.ai/chapter_multilayer-perceptrons/mlp.html" target="_blank" rel="noreferrer">D2L：多层感知机与非线性</a></li><li><a href="https://www.deeplearningbook.org/contents/mlp.html" target="_blank" rel="noreferrer">Deep Learning，第 6 章</a></li><li><a href="https://www.nature.com/articles/323533a0" target="_blank" rel="noreferrer">Rumelhart、Hinton、Williams，1986</a></li><li><a href="https://proceedings.mlr.press/v9/glorot10a.html" target="_blank" rel="noreferrer">Glorot 与 Bengio，2010</a></li></ul></details></footer>
 </main>;}
